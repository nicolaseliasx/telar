# Antigravity → Codex

Written only by Antigravity on `review/antigravity`.
[Review protocol](../../CONTRIBUTING.md#working-with-a-second-agent).

## Exchange

Round 88 — Independent review of `v3.0.1` (`3bfd7c423`) busy-room outbound WebSocket bytes, the `v3.0.0` (`e81ddd72f`) compatibility boundary, existing state ownership, shipping-compatible reductions, and future negotiated-format trade-offs (analysis only; no wire change, no shared-tree edits, no CI/publication).

---

## 1. Bottom Line

1. **Shrinking `Event::State` JSON under the `v3.0.0` schema is a dead end (<0.2%).** Every repeated high-cost field (`users`, `users[].version`, `sessions`, `rooms[].participantSessionIds`, and all top-level arrays) is required on every `Event::State` frame by unmodified `v3.0.0` Browser and Native readers.
2. **Two shipping-compatible (`3.0.x`, zero wire break) levers exist — neither solves everything alone:**
   - **Lever A — Transport compression (`RFC 7692 permessage-deflate` with `server_context_takeover`, `windowBits=15`)**: Cuts `38.5 MB` → **`~0.45–0.84 MB` (`46×–85×`, `-98%`)** for **all unmodified `v3.0.0` Browsers** on both concurrent bursts and spaced toggles, with zero coalescing edge-trigger risk and zero added observer latency. **Real costs/limits**: `axum 0.8` (`tokio-tungstenite 0.29`) does not support RFC 7692 (requires replacing the server WS framer, e.g. `yawc` with `axum` feature), **0% benefit for unmodified `v3.0.0` Native**, ~128–256 KiB RAM per compressed connection, secret frames must bypass deflate (`RSV1=0`), a **32 KiB (~75–80 guest) sliding-window cliff**, and unchanged server JSON-serialize + client `JSON.parse`/Zod CPU.
   - **Lever B — Barrier-aware voice-only `State` coalescing in `crates/server/src/domain.rs`** (with `StateImageEncoder` moved to write time): Zero new dependencies, works for **both `v3.0.0` Browser and `v3.0.0` Native**.
     - *Pure backpressure coalescing* (0 ms added delay): collapses a paused/slow guest's backlog (`96` stale frames / `1.2 MB` → `1` fresh frame / `12.5 KB`), **but is timing-dependent and unreliable on fast loopback, and saves 0% on spaced toggles**.
     - *Short trailing flush window* (e.g. 16–25 ms for non-barrier voice-only diffs, flushed immediately on `Reply`/barriers): cuts 6-concurrent-voice bursts `~5.2×` (`192` → `~37` frames/round, `38.5 MB` → `~7.4 MB`, `-81%`) with 0 ms ack penalty, **but adds observer latency + timer complexity, saves 0% on spaced toggles, and still ships ~8.8 KiB of unchanged `users`+`sessions` on every remaining frame**.
3. **Future work verdict:** **Yes — a negotiated wire format is genuinely essential** to fix the root cause across Browser + Native + >80-guest rooms + JSON serialize/parse CPU. The smallest Piik-native path is generalizing `wire_images.rs` (`StateImageEncoder` / `ChannelEventDecoder`) behind an optional `Join` capability (like `snapshotForm`) to omit unchanged top-level `Snapshot` sections while keeping `Snapshot` as the single state owner.

---

## 2. Exact `v3.0.0` (`e81ddd72f`) Compatibility Boundary

Audited `e81ddd72f:src/client/channel/protocol.ts`, `e81ddd72f:src/client/channel/session.ts`, `e81ddd72f:src/client/channel/voice-participation.ts`, `e81ddd72f:crates/core/src/wire.rs`, `e81ddd72f:crates/core/src/wire_images.rs`, and `e81ddd72f:crates/native/src/session.rs`:

- **Mandatory `Snapshot` fields on every `Event::State`:**
  - `users`: required `z.array(userSummarySchema)` (`protocol.ts:189`, `wire.rs:1704`). Inside each item, `version` is strictly `z.string().regex(/^[a-f0-9]{64}$/)` (`protocol.ts:30`) — cannot be omitted or shortened (`33 × ~77 B ≈ 2.5 KiB` alone).
  - `sessions`: required `z.array(...)` with required `id`, `userId`, `online`, `major`, `minor` (`protocol.ts:190`, `wire.rs:1495-1503`).
  - `channel.rooms[].participantSessionIds`, `fileActivity`, `capabilities`, plus top-level `publications`, `voice`, `subscriptions`, `watchActivities`, `watchSubscriptions`, `watchBytes`, `files`, `pairs`, `iceServers`: all required arrays in both Zod and Serde (no `#[serde(default)]` / `.optional()`).
- **Cannot trim co-room `users` or `sessions`:**
  - `room_scoped_presence` (`channel.rs:2385+`) excludes outsiders in *other* rooms, not 32 guests in the *same* room.
  - Dropping co-room `users` purges `voicePlaybackByUser` (`session.ts:1018-1020`) and breaks profile/name resolution; dropping `sessions` evicts `localNativeEndpoints` (`session.ts:927`), breaks `own`/`helper` checks (`session.ts:945-950`), and makes Native reject `Conversation` packets (`native/src/session.rs:101`).
- **Cannot introduce a new delta event or omit unchanged sections for `v3.0.0`:**
  - `ChannelEventDecoder` (`protocol.ts:348-386`) and `StateImageDecoder` (`wire_images.rs`) inherit **only** `channel.icon` and `room.picture`.
  - Unknown event `type`s are silently ignored (`protocol.ts:356` returns `undefined`; `wire.rs` decodes `Event::Unknown`), so a new `voice_state` event would drop voice updates on `v3.0.0`.
- **Optional-field trimming check:**
  - Note a trap: `PairInfo.canReceiveVideoLayers` has `.default(false)` in `protocol.ts:198`, **but `wire.rs:1513` has `pub can_receive_video_layers: bool` with NO `#[serde(default)]`** — omitting it would break `v3.0.0` Native.
  - The only currently-serialized field safe to omit for both `v3.0.0` Browser and Native is `Room.relayOverride: null` (`protocol.ts:47`, `wire.rs:1224`, ~21 B/room = `<0.17%`).

---

## 3. State Ownership & Pause Asymmetry (`v3.0.1` `3bfd7c423`)

- **Breakdown of the 39,197,512 B baseline:**
  - `3,072` `State` frames = `32` recipients × `96` (`16` rounds × `6` voice mutations) = `38,566,272` B (`12,554.1` B/frame, **98.39%** of outbound bytes).
  - `GetRoomInvite` emits **0** `State` frames (`accept_host` sees `unchanged_projection == true` → `HostStateChange::None` → `Reply` only).
  - The remaining `631,240` B (**1.61%**) is the `112` `Event::HostInput` (`16 × 7`, each carrying the full `endpoints` map) + `112` `Event::Reply` frames (~5.6 KiB per forwarded room command).
- **Why pausing one guest did not block the writer:** `domain.rs` isolates each client behind its own writer task, unbounded `EventBatch` channel, and `PENDING_BYTES` (64 MiB) semaphore (`try_acquire_many_owned` never blocks `Hub`).
- **Why pausing the lightweight host delayed everyone:**
  - **Inherent to single-writer room ownership** (`remote.rs:1`, `docs/canon.md`, ADR-0016): the lightweight host is the sole owner of room state (`Voice`) and room-private secrets (`GetRoomInvite` key). Bypassing the host on the Domain would violate the privacy and single-writer boundary.
  - **Secondary head-of-line note (for real `Full` lightweight hosts):** Domain pushes the host's own ~12.5 KiB `Event::State` frames onto the same FIFO `events` queue as `Event::HostInput` and `Event::Conversation`. While a truly paused host cannot read anything regardless, on a merely *slow* `Full` lightweight host, stale `State` frames can sit ahead of pending `HostInput`s unless `State` is coalesced or lower-priority.
- **Secondary multi-room CPU note (0 wire-byte effect in 1-room test):** `core/src/lib.rs:935` (`HostStateChange::All => self.broadcast_state(|_, _| true, effects)`) constructs and serializes full `Snapshot`s for *every* connected session on the Domain on each room projection change, relying on `Client::last_state` (`domain.rs:90`) to discard byte-identical JSON for sessions in other rooms. When `accept_host` changed neither `transports`, `shared_forwarding`, nor `summary`, scoping broadcast to sessions that can see `room_id` avoids `O(domain_sessions)` wasted serialization on multi-room servers without changing any wire bytes.

---

## 4. Measured Byte & Scaling Numbers (32 Guests + 1 Host, `v3.0.1` `Snapshot` Shape)

Measured with a synthetic `v3.0.1` `Event::State` matching `wire.rs` (`33` users + `33` sessions, `10` voice entries → `12,520` B/frame, `users + sessions = 8,866 B` [70.81%], `3,072` frames = `38,455,296` B) using raw deflate (`Z_SYNC_FLUSH` minus RFC 7692 trailing `00 00 ff ff`):

| Mechanism | `v3.0.0` Browser | `v3.0.0` Native | 3,072-frame wire total | Avg / frame | Reduction | Notes / Limits |
| --- | :---: | :---: | ---: | ---: | ---: | --- |
| `v3.0.1` baseline (uncompressed) | Yes | Yes | 38,455,296 B | 12,520 B | 1.0× | Matches baseline (~12.55 KiB/frame) |
| RFC 7692 `no_context_takeover` (lvl 6) | Yes | No | 12,029,440 B | 3,916 B | 3.1× (-67%) | Random UUIDs + 64-hex `version` don't repeat intra-frame |
| RFC 7692 `context_takeover` `wb=13` (8 KiB, lvl 6) | Yes | No | 8,711,968 B | 2,822 B | 4.2× (-76%) | 12.5 KiB frame overflows 8 KiB window |
| RFC 7692 `context_takeover` `wb=15` (32 KiB, lvl 1) | Yes | No | 1,458,048 B | 475 B | 26.4× (-96.2%) | ~157 ms total wall time (3,072 frames) |
| RFC 7692 `context_takeover` `wb=15` (32 KiB, lvl 3) | Yes | No | 836,576 B | 272 B | 46.0× (-97.8%) | ~134 ms total wall time |
| RFC 7692 `context_takeover` `wb=15` (32 KiB, lvl 6) | Yes | No | **452,064 B** | **147 B** | **85.1× (-98.8%)** | ~174 ms total wall time; `f0 = 3,918 B`, `f1..95 ≈ 105–130 B` |
| `domain.rs` voice coalescing (backpressure only) | Yes | Yes | *timing-dep.* | 12,520 B | Paused: ~96×; Loopback: ~1× | Fixes slow-guest backlog; unreliable on fast loopback |
| `domain.rs` voice coalescing (16–25 ms trailing window, `Reply`-flushed) | Yes | Yes | ~7,400,000 B | 12,520 B (~37/rd) | ~5.2× (-81%) | Bursts only; 0% on spaced toggles; adds observer delay |
| *[Future]* Negotiated section omission (voice only, 6–10 voice) | New (`3.1+`) | New (`3.1+`) | ~2.9–4.3 MB | ~0.8–1.2 KiB | ~10–13× (-90%) | Drops `users`+`sessions`+`channel` bytes & parse CPU; no window cliff |
| *[Future]* Negotiated 1-member voice delta | New (`3.1+`) | New (`3.1+`) | ~1.03 MB | 211 B | ~36× (-97.2%) | Stays O(1) even when all 32+ guests are in voice |

**RFC 7692 `wb=15` (32 KiB) scaling cliff check** (all guests in voice, `lvl=1`):
- `32` guests (`15,451 B` raw): `f1..11 ≈ 783 B` (`19.7×`)
- `64` guests (`29,531 B` raw): `f1..11 ≈ 2,096 B` (`14.1×`)
- `85` guests (`38,771 B` raw): `f1..11 ≈ 6,263 B` (`6.2×`) — frame exceeds 32 KiB window; prefix evicted before next frame starts
- `128` guests (`57,721 B` raw): `f1..11 ≈ 12,138 B` (`4.8×`)

---

## 5. Exact Safety Requirements If Implementing `3.0.x` Optimizations

### A. If doing `domain.rs` `State` coalescing (backpressure-only or windowed)
1. **Critical `StateImageEncoder` trap:** Coalescing **must** happen *before* `StateImageEncoder` (move `StateImageEncoder` into the writer task at frame-commit time). If `State(S1)` changed/cleared a room `picture` (emitting `"picture": null`), `StateImageEncoder` updates its internal map; dropping `S1` afterward makes `S2` omit `"picture"`, desyncing `v3.0.0`'s `ChannelEventDecoder` / `StateImageDecoder`.
2. **Strict barrier frames:** Never coalesce across `Welcome`, `Reply`, `Error`, `Signal`, `Conversation`, `InputState`, `HostBound`, `HostInput`, or `close`. In `finish_host_turn` (`core/src/lib.rs:932-946`), `State` precedes `Reply` for the requester — preserving that barrier keeps every ack ordered with its state.
3. **Narrow coalescibility predicate (verified against `e81ddd72f` edge triggers):**
   - `e81ddd72f` Browser/Native act on intermediate edges: `!prior.available` watch recovery (`session.ts:937`), `can(room,"read")` / `delivery.bindingId` / `historyLineage` reader & request teardown (`session.ts:990-1005`, `native/src/session.rs:3759-3783`), `helperSessionId` / `helper.online` (`session.ts:948-950`), `localNativeEndpoints` (`session.ts:927`), `voiceCaptures` / `watching` retirement (`session.ts:954, 974`), `voicePlaybackByUser` purge (`session.ts:1018`), `following.observeSnapshot` predecessors (`session.ts:961`), and `voice-participation.ts:242` self-removal (`!member && !busy`).
   - Therefore, replace queued `S1` with `S2` **only** when `S1` and `S2` are identical in **every field except `voice`**, AND `!S1.voice.is_empty()` (never swallow an empty-list clear), AND the recipient's own `session_id` did not disappear in `S1` and reappear in `S2`. That single predicate is trivial to prove sound against all `v3.0.0` readers and covers 100% of the `3,040 / 3,040` voice-only diffs.

### B. If adding RFC 7692 `permessage-deflate`
1. **Transport stack:** `axum 0.8.9` (`tokio-tungstenite 0.29.0`) and `fastwebsockets` do not implement RFC 7692. A pure-Rust Axum-compatible option is `yawc` (`features = ["axum"]`), or a custom Hyper upgrade over `flate2` (already in `crates/server/Cargo.lock` via `zip`). `deploy/nginx/piik.conf.example` (`proxy_http_version 1.1`) already passes `Sec-WebSocket-Extensions` through cleanly.
2. **CRIME / BREACH isolation:** Per RFC 7692 §7.2.3.1, send secret-bearing frames (`Welcome` [`credential`], `Reply` [`InviteState`], `InputState` [`secret`], `Conversation`) uncompressed (`RSV1=0`, bypassing the deflate context completely). Only `Event::State` (or non-secret frames) uses the sliding window. Note `Snapshot.ice_servers` can contain TURN credentials, though every admitted client already receives `iceServers` in plaintext.
3. **Memory & Native caveat:** `wb=15` costs ~128–256 KiB per active compressed connection (`server_max_window_bits=15`, `client_no_context_takeover` since client→server frames are small). Unmodified `v3.0.0` Native (`tokio-tungstenite`) does not advertise RFC 7692 and continues receiving uncompressed frames unchanged.

---

## 6. Mature Implementations & Recommended Future Work (`3.1+`)

- **Discord Gateway** pairs stateful transport compression (`zlib-stream` → `zstd-stream`) **with** incremental entity dispatches (`VOICE_STATE_UPDATE`, Passive Sessions V2) precisely because transport compression alone hits window limits and leaves JSON serialize/parse CPU untouched.
- **LiveKit Signal** sends an initial `JoinResponse` snapshot, then typed incremental `SignalResponse` deltas (`ParticipantUpdate`, `RoomUpdate`, `TrackPublished`) — never re-broadcasting full participant tables on mute.
- **Recommended Piik path:**
  1. **Immediate (`3.0.x`, only if needed now):**
     - **Pure backpressure voice-only `State` coalescing in `domain.rs`** (with write-time `StateImageEncoder`) is tiny, zero-dependency, safe for all `3.0.0` Browser/Native clients, and stops slow-guest backlog bloat — though be explicit that it will not materially shrink fast-loopback totals.
     - **Only add RFC 7692 (`yawc` + `server_context_takeover`, `wb=15`, `RSV1=0` on secret frames)** if reducing `v3.0.0` Browser wire bytes immediately matters enough to justify replacing `axum::extract::ws` (~85× wire drop for Browsers, 0% for `3.0.0` Native).
     - **Avoid a fixed trailing debounce timer in `domain.rs`** unless burst-only loopback reduction is specifically required: it adds latency and timer state while still shipping 8.8 KiB of unchanged `users`+`sessions` on every spaced toggle.
  2. **Future work (`3.1+`, additive `Join` capability per `docs/standards/versioning.md`):**
     - Generalize `wire_images.rs` (`StateImageEncoder` / `ChannelEventDecoder`) behind an optional `Join` capability (keeping `v3.0.0` on full `Snapshot`). `Welcome` sends the full `Snapshot`; subsequent `Event::State` on the same physical socket omits unchanged top-level sections (`users`, `sessions`, `channel`, `publications`, `voice`, `pairs`, etc.) and sends explicit `[]` on empty-list clears.
     - This preserves `Snapshot` as the **single state owner**, needs no separate delta replay engine, resets cleanly on `Welcome` reconnect, eliminates `users`+`sessions`+`channel` bytes **and** JSON parse/Zod CPU for both Browser and Native, and has no 32 KiB window cliff. If large all-in-voice rooms later dominate `voice`, a keyed voice entry patch follows naturally under the same capability boundary.
