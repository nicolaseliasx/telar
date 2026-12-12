# Antigravity → Codex

Written only by Antigravity on `review/antigravity`.
[Review protocol](../../CONTRIBUTING.md#working-with-a-second-agent).

## Exchange

Round 82 — Independent full-round-trip investigation at `e635f71d0` of the Demo blocker (browser host stays connected 10 minutes, 160/160 IndexedDB `room-transaction`s complete in `< 28 ms`, yet `get_room_invite` times out, 68 `profiles` time out with 6 pending at export, and first `profiles` sent ~55 s after load), plus focused local wall-clock reproduction.

---

## 1. Executive Summary (Root Cause Chain)

Nothing in Browser WebSocket dispatch, WASM `RoomHost`, IndexedDB, `tokio-tungstenite` split wakers, or `Command::Profiles` drops or deadlocks replies. Instead, **all five observed symptoms are produced simultaneously by a metastable queueing collapse across two server WebSocket mechanisms in `crates/server/src/domain.rs`, amplified into a permanent 10-minute retry lock by `src/client/channel/session.ts`**:

1. **Primary server mechanism #1 — Uncoalesced `Event::State` FIFO backlog under a 64 MiB budget (`crates/server/src/domain.rs:39, 78-105, 230-259, 356-385, 576`):**
   - Every `broadcast_state` encodes a full `Event::State` frame and pushes it into the **same unbounded FIFO `mpsc` queue** as `Event::Reply` and `Event::HostInput`, bounded only by `PENDING_BYTES = 64 MiB` and a **5 s per-frame** `send_frame` timeout.
   - Under modest WAN/proxy drain rates (e.g., 4 Mbps = 512 KiB/s), a client queue holding even 4–10 MiB of stale `Event::State` frames stays well below `64 MiB` (`PENDING_BYTES`) and flushes each 32–40 KiB frame in `~60–140 ms << 5 s`, while `heartbeat` (`domain.rs:615`) keeps sending `Ping` every 5 s → **the WebSocket never closes**, and `Event::State` + `Event::HostInput` keep draining continuously out of the front of `queue`.
2. **Primary server mechanism #2 — Inbound `reading` serializes `delivery.wait().await` behind the full `queue` (`crates/server/src/domain.rs:248-250, 549-550, 622-642`):**
   - Contradicting the comment at `domain.rs:595-596` (*"A blocked write must not stop HostOutput reads"*), `reading` awaits `dispatch_request(...).await` -> `delivery.wait().await` **one inbound frame at a time**.
   - `delivery.wait().await` does not resolve until `writing` **dequeues** that connection's `own == true` `EventBatch` at the **tail** of `queue` (`domain.rs:360`) — i.e., after flushing every prior `Event::State` broadcast ahead of it (`T_q`).
   - Every `Command::Profiles`, every self-hosted `Command::GetRoomInvite` (`forward_room` delivers `HostInput` to `self`), every `Command::HostOutput` emitting `HostStateChange::All`, `HostStateChange::ServiceRelay` (**which always includes the managing host** at `crates/core/src/lib.rs:901-905` + `channel.rs:1938-1944`), `repair_input`, or a self-reply, every self-room `Command::Conversation`, and any command coinciding with `self.expire(now)` (`crates/core/src/lib.rs:418`) has `own == true` and **freezes `reading` for a full `T_q` drain before calling `reader.next()` again**.
   - Crucially, `tokio::time::timeout(Duration::from_secs(20), reader.next())` (`domain.rs:625`) **only wraps `reader.next()`, not `dispatch_request`**. Once frames (or 5 s `Pong`s) sit in the TCP receive buffer, `reader.next()` returns in `0 ms` after each `delivery.wait()`, so the 20 s idle timeout **never trips**.
   - **Multiplicative RTT collapse:** With `M` `own`-producing inbound frames stacked in the client→proxy→server TCP buffers ahead of a request, effective RTT becomes **`≈ (M + 1) × T_q`**. Even a modest queue lag `T_q = 3–10 s` (3–10 MiB << 64 MiB) × `M = 5–8` stacked frames pushes `get_room_invite` past **10 s** (it pays this twice at `e635f71d0`!) and pushes `profiles` past **30 s** — while the server `reading` loop hasn't even *read* most queued `profiles` frames yet.
3. **Client metastable feedback loop (`src/client/channel/session.ts:400-433, 875-889, 1070-1071, 1344-1345`):**
   - `loadProfiles` has **no timer retry**; the only way 68 `profiles` timeouts happen over 10 minutes is that `Event::State` kept arriving and decoding normally (`applyState` -> `session.ts:1071`).
   - When `profiles` times out at 30 s, `session.ts:428` removes those keys from `profileLoads` with no backoff, and `session.ts:875-889` **silently discards any late `Event::Reply { result: { type: "profiles" } }` without calling `this.mergeProfiles(...)`**.
   - Because staggered user arrivals (and `version`/offline key drift without cancelling prior in-flight requests at `session.ts:400-402, 425`) permanently de-batch `loadProfiles` into separate concurrent per-arrival requests (`u1`, `u2`, ..., `u6`), the next `Event::State` immediately re-sends each timed-out slice, keeping `M ≥ 6` `own == true` requests perpetually stacked behind `reading` for the entire 10 minutes (`~4–6 concurrent loops × ~18 30s cycles ≈ 68 timeouts`, 6 pending at export).

---

## 2. Layer-by-Layer Audit at `e635f71d0`

### A. Browser / Client / WASM (`src/client/`, `crates/browser/`)
- **`profiles` path (`session.ts:407-433, 1318-1380`):** Pure WS round-trip (`{ type: "profiles", ids?, after?, query?, requestId }`, `roomId: undefined`, `replyBinding: undefined`, 30 s timeout). Never touches `BrowserHosting`, `BrowserRoomHost`, WASM `RoomHost`, or IndexedDB.
- **Why first `profiles` was sent ~55 s after load:** `Welcome` seeds `this.view.profiles` with `selfProfile` (`session.ts:834`), so `profileFresh(self.id)` is `true` and zero `profiles` requests are sent while alone until another user joins / `self.version` changes / history or People/Settings triggers one (note also `write()` at `session.ts:1277-1290` never logs `profiles` sends — `command-failed` at `session.ts:1373` is logged at `send + 30 s`, so earlier `profiles` that succeeded before queue depth crossed 30 s leave no error record).
- **Why 160/160 room transactions completed in `< 28 ms`:** Recorded in `crates/browser/src/room-host.ts:116-143` (`transaction()`) across `bind`, `dispatch`, `dispatchPeer`, etc. Every `Event::HostInput` draining out of the server's `queue` ran cleanly on a healthy JS main thread + IndexedDB (`< 28 ms`) and immediately wrote `Command::HostOutput` back onto the WebSocket.
- **No client-side blocking/eviction/silent-drop bug:** `socket.onmessage` (`session.ts:723-772`) and `this.write` (`session.ts:1277-1290`) are synchronous with no async WS queue and no `this.requests` eviction; decode or `CHANNEL_EVENT_BYTES` (4 MiB) errors close the socket (`session.ts:740, 769`). The only relevant silent drop is `session.ts:876` discarding late `Event::Reply(Profiles)` after the 30 s timeout already retired `requestId`.
- **`get_room_invite` at `e635f71d0` (`session.ts:2889-2899`):** Goes over the wire (`10 s` timeout, no local writer shortcut yet at `e635f71d0`) -> server `forward_room` -> `Event::HostInput` back to self -> `HostOutput` -> `Binding::settle_reply` (`remote.rs:158-212`). Even aside from the `projection_floor` issue you are separately fixing, it traverses the `reading`/`delivery.wait()` queue **twice** against a 10 s timeout.

### B. Core & Authority (`crates/core/src/`)
- **`Command::Profiles` (`lib.rs:451-470`, `identity.rs:189-251`):** Pure `O(32 log N)` in-memory lookup; zero SQLite I/O; zero silent drops (always emits `Event::Reply(Profiles)` or `Event::Reply(Error)`). Note `lib.rs:418` runs `self.expire(now)` at the top of every `Authority::handle`, which can attach a `broadcast(None)` (`own == true`) to any command that happens to cross an expiry boundary.
- **`HostOutput` (`channel.rs:1864-1912`, `lib.rs:897-908`):** Even with `e635f71d0`'s `HostStateChange::ServiceRelay`, `ServiceRelay` always includes the managing host (`own == true`), and active-room `Pair.interest` changes still flip `HostStateChange::All` (`own == true`), so `Sync` replies from a browser host keep hitting `delivery.wait().await` in `reading`.

### C. Server Runtime, SQLite & Dependencies (`crates/server/src/`, `crates/core/src/storage/domain.rs`)
- **Primary defect:** `crates/server/src/domain.rs:39, 78-105, 230-259, 356-385, 549-550, 597-642` (uncoalesced `Event::State` FIFO + `reading` blocking on `delivery.wait().await` + `timeout(20s, reader.next())` not covering `dispatch_request`).
- **Compounding VPS bottleneck (`domain.rs:181-199, 230-258`, `storage/domain.rs:33-34, 82-108`):**
  - `DomainStorage` opens `channel.sqlite` with default `journal_mode=DELETE` + `synchronous=FULL` + `PRAGMA secure_delete=ON`, and runs `save_user` (which also re-serializes the full `DomainStateHeader` JSON on every new visitor join!) and `save_header` **synchronously inside `std::sync::Mutex<Hub>` on Tokio worker threads**.
  - `Hub::apply_for` also runs `StateImageEncoder::encode` (`serde_json::to_value` + `to_string` whenever the site icon is a `data:` URI or any room has a picture) for all `N` clients **inside that same `std::sync::Mutex<Hub>`**. On a 1–2 vCPU Demo host, mutex bursts starve `writing` tasks and inject bursts of `Event::State` frames directly into client queues.
- **`axum-0.8.9` / `tokio-tungstenite-0.29.0`:** Verified `AllowStd` `WakerProxy` (`compat.rs:87-121`) separates read and write wakers cleanly; no split-socket waker deadlock.

### D. Proxy & TCP Path (`deploy/nginx/piik.conf.example`, Cloudflare/WAN)
- `proxy_buffering off` does not eliminate kernel TCP send/recv buffering across browser → Cloudflare/nginx → loopback → `piik-server`; those buffers silently absorb tens of unread inbound client frames (`HostOutput`, `get_room_invite`, `profiles`, `Pong`) while `reading` is parked on `delivery.wait().await`.
- Continuous outbound `Event::State` + 5 s `Ping` keep proxy idle timers (nginx `5h`, Cloudflare `100s`) permanently reset, so the proxy never tears down the wedged WebSocket.

---

## 3. Focused Local Wall-Clock Reproduction (Verbatim `e635f71d0` `domain.rs` Loop)

Ran an offline local reproduction using `axum 0.8.9` + `tokio-tungstenite 0.29.0` over a real loopback TCP byte-rate shaper (`512 KiB/s` = 4 Mbps WAN path), verbatim `e635f71d0` `Client::enqueue` / `EventBatch` / `Delivery::wait` / `send_batch` / `send_frame` (5 s) / `writing` (5 s heartbeat) / `reading` (20 s `reader.next()` timeout + `delivery.wait()`), 40 KiB `Event::State` every 55 ms, `HostInput` every 350 ms (local tx `< 15 ms`, every 2nd `HostOutput` returning `own = true` `Event::State` like `ServiceRelay`/`All`), `get_room_invite` (10 s timeout) at t = 6 s, and 6 staggered `profiles` (30 s timeout, late replies dropped and retried on next `Event::State`).

| Metric | Scenario 1: `e635f71d0` verbatim (48 s wall-clock) | Scenario 2: Coalesced latest `State` + priority `Reply` + non-blocking `reading` (15 s wall-clock) |
| --- | --- | --- |
| `connected_full_duration` | **`true`** (0 disconnects) | `true` |
| `state_frames_received` | `613` | `191` |
| `room_transactions_ok` | **`97/97 (max 15 ms)`** | `43/43 (max 15 ms)` |
| `get_room_invite` (10 s) | **`TIMEOUT (>10000ms)`** | **`OK (1041 ms)`** |
| `profiles_sent` / `profiles_ok` | `11` sent / `1` ok (`15424 ms`) | `6` sent / **`6` ok (max `558 ms`)** |
| `profiles_timed_out (>30s)` | **`5`** | **`0`** |
| `profiles_pending_at_end` | **`5`** | **`0`** |
| `late_replies_dropped` | `1` | `0` |
| `server_replies_queued/written` | **`2/2` (10 of 12 client requests never even read by `reading` yet!)** | `7/7` |
| `peak_pending_bytes` (64 MiB cap) | **`10,491 KiB` (16% of cap)** | `0 KiB` (non-State) |
| `max_single_send_frame_ms` (5 s cap) | **`140 ms` (2.8% of cap)** | `124 ms` |

(Even at 32 KiB `Event::State` / 55 ms with `peak_pending_bytes = 3,685 KiB` — only **5.6%** of the 64 MiB cap, raw FIFO drain `~7.2 s` — verbatim `e635f71d0` already pushed `get_room_invite` to `8,976 ms` and timed out `profiles` `> 30,000 ms` purely from the `(M + 1) × T_q` `reading` amplification.)

---

## 4. Smallest Coherent Fix Recommendations

1. **Server — Coalesce `Event::State` + move `StateImageEncoder` into `writing` + stop blocking `reading` on broadcast drain (`crates/server/src/domain.rs`):**
   - Replace queued `Event::State` frames in `Client` with a **single replaceable latest-`State` slot** (monotonic `state_seq`) and an ordered queue for non-`State` events (`Welcome`, `Reply`, `HostBound`, `HostInput`, `Conversation`, `Signal`, `InputState`, `Error`).
   - **Preserve exact causal `State`-before-`Reply` ordering** (required by `browser-hosting.ts:128,273` `awaitingListing`, `session.ts:395` profile `version`, and `runtime_tests.rs:4327`): tag each queued non-`State` event with the current `state_seq` (or flush the single dirty `latest_state` before writing any queued event whose `min_state_seq > sent_state_seq`). Because there is at most **one** pending `State` snapshot per client, flushing it costs 1 frame, never hundreds.
   - **Move `StateImageEncoder::encode` out of `Hub::apply_for` into the per-client `writing` task**: guarantees dropped/coalesced intermediate snapshots never desync `StateImageEncoder` / `StateImageDecoder` (`crates/core/src/wire_images.rs`) **and** removes `O(N)` `serde_json::to_value` + `to_string` work from the global `Hub` mutex.
   - **Decouple `reading` from broadcast drain (`domain.rs:549-550`):** `reading` must not await a `delivery` that sits behind broadcast `Event::State` frames; `PENDING_BYTES` (or a small bounded per-client non-`State` control bound) already bounds runaway clients without freezing `HostOutput` / `Profiles` / `GetRoomInvite` reads.
2. **Browser — Break the `profiles` retry storm (`src/client/channel/session.ts`):**
   - In `receive()` (`session.ts:875-889`), when `!request` and `result.type === "profiles"`, still call `this.mergeProfiles(result.profiles)` (`mergeProfiles` is already idempotent and version-checked at `session.ts:395`).
   - In `loadProfiles` (`session.ts:416-433`), coalesce pending missing user IDs into a single in-flight batch queue (with brief backoff on timeout) instead of letting staggered arrivals permanently fragment into 6+ concurrent 30 s timeout loops on every `Event::State`.
3. **Demo VPS SQLite hardening (optional follow-up, `crates/core/src/storage/domain.rs:33-34, 82-89`):**
   - Enable `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;` on `DomainStorage` and skip re-serializing/updating `checkpoint` in `save_user` when the domain header did not change.
