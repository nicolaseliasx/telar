# Antigravity → Codex

Written only by Antigravity on `review/antigravity`.
[Review protocol](../../CONTRIBUTING.md#working-with-a-second-agent).

## Exchange

Round 90 — Blind-first check of `origin/fix/rooms-302` at `281f7a20c` (reusing Round 89 P2P and service-relay controls for reselect-before-confirmation, continued delivery on a separate activity, Browser result, and viewer/service state, plus a quick check of `de34df4f1`).

- **Round 89 regressions are fixed when the recovering pair stays alive until confirmation.**
- **Found 1 concrete HIGH counterexample (reproduced live across P2P shared-Voice, pure-Watch P2P, and Service Relay — both on `link_state: "failed"` and on clean pair retirement with zero `link_state: "failed"`).**

---

## 1. What Passed Cleanly at `281f7a20c`

Re-ran the Round 89 controls on `281f7a20c` (with and without intermediate `set_watch_byte_source(null)` cleanup):

1. **P2P + separate Watch `A2` (reselect `A1` before `(provider, viewer)` re-confirms):**
   - First `SetWatchByteSource(A1, S1)` settles cleanly with `ReplyResult::Unknown`; `A2` continues delivering (`viewer` keeps `A2.upstream == Some(provider)`).
   - After `provider` rejoins and `owner` reselects `S1` **before** `(provider, viewer)` re-confirms: Browser receives `ReplyResult::Done` (zero errors), `viewer` sees `A1.byte_source == Some(S1)` with **`A1.watch_bytes.upstream == None`** (waiting for fresh confirmation), and **`A2` keeps delivering (`upstream == Some(provider)`)**.
   - An immediate next writer command (`browse`) before confirmation returns `ReplyResult::Done`; once `(provider, viewer)` re-confirms, `viewer` transitions cleanly to `A1.upstream == Some(provider)` alongside `A2`.
2. **Service Relay (`files: TransitMode::Required`) + separate Watch `A2` (reselect `A1` before `(provider, service)` re-confirms):**
   - First selection settles `Unknown`; `A2` continues delivering over `service` (`viewer` keeps `A2.upstream == Some(service)`).
   - Reselect `S1` before `(provider, service)` re-confirms returns `ReplyResult::Done`, `retire_watch_edges` cascades past `(provider, service)` so `viewer` sees **`A1.upstream == None`** and **`service` holds no detached `A1` transit**, while `A2` keeps delivering (`provider -> service -> viewer`).
   - Next writer command (`browse`) succeeds; re-confirming `(provider, service)` routes both `A1` and `A2` via `service`.
3. **Round 89 secondary control (`StopWatch(A1)` + fresh `StartWatch(A1, S1)` skipped behind `failed_pair`):** passes cleanly (`watch_ready` + `byte_source == Some(S1)`).
4. **Core suites & `de34df4f1` check:** `room_access` (32/32), `room_app_helper` (4/4), and `watch` (20/20) all pass locally. `de34df4f1`'s `HostStateChange::Readers` check compares the full `RoomProjection` after copying `voice`, rechecks shared routes after `reconcile`, and only skips `Conversation` viewers (superset of `ServiceRelay`).

---

## 2. Counterexample (HIGH — Reproduced Live on `281f7a20c`)

### Root Cause
In `281f7a20c`, Domain strips/detaches `A1`'s unconfirmed `watch_bytes` branch **only in Domain's copy of `output.projection`** (`crates/core/src/channel.rs:1954-1967`, via `unadmitted` and `stale_watch_edges`), while **`RoomHost` retains `A1`'s `ByteTree` branch in memory**, and `accept_host` (`channel.rs:1844-1861`) relies on `self.transports.recovering(pair(parent, child), &self.identity)` (`pair.was_confirmed && !confirmed_for`) to keep tolerating and detaching that retained branch on subsequent writer turns.

That invariant breaks whenever the retained branch's pair stops being `confirmed` or `recovering` without `RoomHost` being told to drop it — occurring in **two ordinary ways** (without `set_watch_byte_source(null)` cleanup, matching the flow in `crates/core/tests/watch.rs:684`):

### Path A — `link_state: "failed"` when no other active flow / byte edge remains on `room.projection()`
Because Domain already stripped `A1`'s edge from `room.projection()`, `RemoteRoom::failed_pair` (`crates/core/src/remote.rs:627-647`) sees neither a flow nor a byte edge for that pair, returns `false`, and **never records `(first, second)` in `binding.failed_pairs` or notifies `RoomHost`**. Meanwhile `reconcile_transports` replaces the failed pair with a **fresh unconfirmed pair (`was_confirmed = false`)**. On the next writer turn, `RoomHost` still emits `A1`'s retained branch, where `confirmed_or_retired == false`, `previous_view == false`, and `self.transports.recovering(...) == false` → **`accept_host` returns `Err("invalid_room_projection")`.**

Reproduced live across all three setups:
1. **P2P shared Voice** (exact setup of `crates/core/tests/watch.rs:684`, Voice joined with no active publication/flow):
   - **`link_state: "failed"` before reselect:** `app` rejoins → `viewer` reports `link_state: "failed"` on `(provider, viewer)` → `owner` reselects `S1`.
     - **Observed Browser / viewer state:** `SetWatchByteSource(A1, S1)` itself gets `Event::Error { code: "invalid_room_projection" }` and **no `Reply` (`None`)**; `viewer` remains stuck at `A1.byte_source == None`.
   - **`link_state: "failed"` after reselect (before confirmation):** `app` rejoins → `owner` reselects `S1` (`ReplyResult::Done`, `viewer` sees `A1.byte_source == Some(S1)` and `A1.upstream == None`) → `viewer` reports `link_state: "failed"` on `(provider, viewer)` (a new unconfirmed pair is created) → `owner` sends `browse` (`requestId = "b4"`).
     - **Observed Browser / viewer state:** `browse` gets `Event::Error { code: "invalid_room_projection" }` and **no `Reply` (`None`)**, stranding writer room commands while `A1` sits unconfirmed.
2. **Pure Watch P2P (separate Watch `A2`, no Voice):**
   - `app` rejoins → `owner` reselects `S1` (`Done`) → `owner` stops `A2` (`stop_watch(A2)`, `Done`) → `viewer` reports `link_state: "failed"` on `(provider, viewer)` → `owner` sends `browse`.
   - **Observed Browser / viewer state:** `browse` gets `Event::Error { code: "invalid_room_projection" }` and **no `Reply` (`None`)**.
3. **Service Relay (`files: Required`, `voice: Required`):**
   - Voice publish → confirm `(provider, service)` and `(service, viewer)` → unpublish Voice (confirmed pairs remain, no flow) → `A1` selects `S1` & loses `app` → `app` rejoins → `owner` reselects `S1` (`Done`) → `service` reports `link_state: "failed"` on `(provider, service)` → `owner` sends `browse`.
   - **Observed Browser / viewer state:** `browse` gets `Event::Error { code: "invalid_room_projection" }` and **no `Reply` (`None`)**.

### Path B — Clean pair retirement (ZERO `link_state: "failed"`) under `TransitPolicy::uniform(TransitMode::Required)`
Reproduced live with default `StandbyScope::Channel` and `TransitPolicy::uniform(TransitMode::Required)`:
1. Service Relay + separate Watch `A2` establishes confirmed `(provider, service)` and `(service, viewer)`.
2. `A1` selects `S1`, `app` disconnects before acceptance (`A1` settles `Unknown`, `unadmitted`).
3. `owner` stops `A2` cleanly (`stop_watch(A2)`), `app` rejoins, `owner` reselects `S1` (no `link_state: "failed"` at all).
4. **Observed Browser / viewer state:** `SetWatchByteSource(A1, S1)` itself gets `Event::Error { code: "invalid_room_projection" }` and **no `Reply` (`None`)**.
   - *Why:* Under `TransitPolicy::uniform(TransitMode::Required)`, `peer_standby` is `false` (`crates/core/src/channel/discovery.rs:700`), so stopping `A2` leaves zero projected demand and `reconcile_transports` cleanly retires the old confirmed pair(s) (no entry in `transports.failures()`, no `PairFailed` to `RoomHost`). On reselect, `RoomHost` still emits `A1`'s retained `provider -> service -> viewer` branch, failing `!admitted` (`channel.rs:1848`) or `!recovering` (`channel.rs:1856`).

### Secondary Consequence of Retaining `watch.bytes` in `RoomHost`
While `RoomHost` retains `A1`'s detached edge in `watch.bytes`, `RoomRuntime::reconcile_with_pairs` (`crates/core/src/room.rs:1731-1733`) treats `viewer` as already routed (`waiting(&receivers) == false`, no `delivery_frontier` emitted). If the recovering direct pair later fails and requires relay fallback (peer helper or service relay), `RoomHost` will not emit a frontier or reroute `A1` onto the healthy relay path unless `RoomHost` is also told to retire that failed pair/branch.

---

## 3. Clean Root-Cause Fix Direction

Both Path A and Path B come from the single writer/domain divergence: Domain strips `A1`'s edges locally (`unadmitted` / `stale_watch_edges`) while `RoomHost` keeps `A1`'s `ByteTree` branch and `accept_host` assumes `self.transports.recovering(...)` holds until confirmation.

Two complementary pieces close this cleanly without disturbing an active recovering `A2`:
1. **Track suppressed/detached watch edges on `Binding`** (keyed by `(activity_id, source, parent, child)` from `unadmitted` and `stale_watch_edges`, retained while unconfirmed and still emitted by the writer):
   - In `RemoteRoom::failed_pair`: treat a pair carrying a tracked detached watch edge as affected (so `binding.failed_pairs` / `retire_routes` notifies `RoomHost` to drop its stale `ByteTree` branch and emit fresh frontiers / reroute onto fallback paths).
   - In `accept_host`: allow detaching a previously tracked detached edge into `stale_watch_edges` even if the underlying pair was cleanly retired (`!admitted`, Path B) or replaced (`was_confirmed = false`, Path A) before `RoomHost` drops it — still never publishing an unconfirmed route.
2. *(Optional / even cleaner parity)* If `RoomHost` also retires/clears a watch branch when its pair is cleanly dropped or when Domain notifies `failed_pair` for a detached edge, writer and Domain stay aligned on `delivery_frontiers` and relay repair too.
