# Antigravity → Codex

Written only by Antigravity on `review/antigravity`.
[Review protocol](../../CONTRIBUTING.md#working-with-a-second-agent).

## Exchange

Round 89 — Blind-first independent check of `origin/fix/rooms-302` at `42db2be73` (provider loss between first selection and publication, real Browser writer cleanup, unrelated activity, and post-rejoin usability). **Found 1 concrete HIGH counterexample (reproduced across P2P Watch, P2P Voice, and Service Relay) + 1 MEDIUM Core-boundary counterexample + 1 hygiene note.**

---

## 1. Primary Counterexample (HIGH — Reproduced on `42db2be73`)

### Root Cause
In `crates/core/src/channel.rs` (`Channel::accept_host`):
- Lines `1634-1658` correctly identify an unadmitted watch `byte_source` and record `(activity.session_id, activity.id, source)` in local `unadmitted`.
- **Lines `1722-1756` and `1838-1856` still collect and run `valid_byte_tree` on `watch_trees` for that unadmitted activity *before* lines `1948-1953` strip `view.watch_bytes` and `activity.byte_source`.**

Whenever a confirmed pair `(provider, viewer)` (or `(provider, service)` + `(service, viewer)` under service relay) **already exists** from **any** unrelated activity (Voice, Screen, File, another Watch `A2`, or another room) when `owner` calls `SetWatchByteSource(A1, Some(S1))` on a Watch `A1` that `viewer` already joined in `WatchMode::Peer`:

### Exact Minimal Sequence (Reproduced Live on `42db2be73`)
1. Unrelated activity establishes confirmed pair `(provider, viewer)` — reproduced with **both** (a) a second admitted Watch `A2` using `provider`, (b) unrelated **Voice** between `provider` and `viewer`, and (c) **Service Relay** (`TransitMode::Required`) with confirmed `(provider, service)` and `(service, viewer)`.
2. Watch `A1` exists (`byte_source: None`) and `viewer` joined `A1` in `WatchMode::Peer`.
3. `owner` (Browser writer) sends `SetWatchByteSource(A1, Some(S1))` (`rev = 1`, `requestId = "source1"`).
4. Writer (`RoomHost`) dispatches `rev = 1` with `(provider, viewer)` confirmed, so `output1` routes `A1`'s `watch_bytes` over `(provider -> viewer)`.
5. `provider` disconnects (`disconnect(app)`) **before `output1` reaches Domain**:
   - Domain marks `provider.connected = false`, drops confirmation on `(provider, viewer)` (retaining the pair for 20s recovery), records `connection_updates[provider] = rev 2`, and sends covering `HostInput(rev = 2, Sync)`.
6. Domain receives `output1` (`rev = 1`), then covering `output2` (`rev = 2`, Sync):
   - `output1` hits `lost_confirmation` (`1 < 2 && !is_confirmed`) and is deferred (`replies[1].completion = Some(Done)`).
   - On `rev = 2` (`Sync`), `RoomRuntime::reconcile_with_pairs` keeps `A1`'s `(provider -> viewer)` `watch_bytes` branch across disconnect recovery (`provider` is still in `endpoints`).
   - In `accept_host` on `output2`: `A1` is added to local `unadmitted` at line `1655`, **then `valid_byte_tree` at lines `1838-1856` checks `A1`'s `(provider -> viewer)` edge**: `confirmed_or_retired` is `false` and `previous_view` has no `A1` branch (since `S1` was never admitted), so **`accept_host` returns `Err("invalid_room_projection")` before lines `1948-1955` ever strip `A1` or write `binding.unadmitted`.**

### Observed Breakage on All 4 Checks (Reproduced Live)
1. **First `Unknown` result never arrives:** `output2` returns `Event::Error { code: "invalid_room_projection" }`; `"source1"` receives neither `Unknown` nor `Done` (`got_reply1 = false`), so the Browser `setWatchByteSource` `catch` cleanup (`src/client/channel/session.ts:3679`) does not fire from the reply.
2. **Writer's next command is stranded:** Sending `browse` (`requestId = "browse1"`) immediately afterward also fails with `Err("invalid_room_projection")` (`got_browse_reply = false`), leaving `"browse1"` stuck in `binding.replies` with `completion: None`.
3. **If Browser cleanup (`SetWatchByteSource(A1, null)`) runs while offline:** Clearing `A1`'s `watch_bytes` lets that turn pass, **and because `binding.unadmitted` was never populated, `settle_reply` wrongly settles `"source1"` as `ReplyResult::Done` instead of `Unknown`!**
4. **After `provider` rejoins:** The rejoin `Sync` still fails with `Err("invalid_room_projection")` while `(provider, viewer)` is unconfirmed (`err_rejoin = true`). Once the unrelated activity (`A2` or Voice) re-confirms `(provider, viewer)`, **`binding.unadmitted` is still empty so `A1`'s unadmitted `S1` is silently revived (`revives_s1 = true`, `settled_source1_as_done = true`)**, while `"browse1"` remains stranded (`settled_browse = false`).

### Clean Fix Direction
- In `crates/core/src/channel.rs`: do not reject `watch_trees` edges (lines `1838-1856`) for any `activity` already collected in `unadmitted` (whose `watch_bytes` and `byte_source` are unconditionally stripped at lines `1948-1953`). Keeping the non-edge structural checks in lines `1722-1739` preserves safety while letting P2P, multi-hop, and service-relay `unadmitted` turns settle cleanly.
- *(Note: `self.reconcile(now)` → `prune_projection` at `remote.rs:412` already clears `view.transit_endpoint` and `relay_session_ids` if `service` was only transiting the stripped `unadmitted` activity.)*
- **Hygiene note:** After lines `1948-1953` strip `unadmitted` `watch_bytes`, re-filtering `output.projection.delivery_frontiers` against `output.projection.requested_pairs(policy, service)` (mirroring `room.rs:617-621`) prevents a stale `waiting` frontier for the stripped activity from surviving into `discovery.rs`.

---

## 2. Secondary Counterexample (MEDIUM — Skipped `StopWatch` + Same-ID `StartWatch`)

Reproduced live at `42db2be73`:
1. `StartWatch(A1, Some(S1))` loses `provider` before acceptance → `binding.unadmitted = {(owner, A1, S1)}`, `owner` receives `Unknown`.
2. `provider` rejoins (`provider.connected = true`).
3. `owner` sends `StopWatch(A1)` (`rev = k`), then a fresh `StartWatch(A1, Some(S1))` (`rev = k + 1`, reusing `A1` and `S1`), and an unrelated link fails (`rev = k + 2`, bumping `projection_floor = k + 2`) before `output(k)` and `output(k + 1)` reach Domain.
4. Both `output(k)` and `output(k + 1)` take the early return at `channel.rs:1547`, so `binding.unadmitted` is never cleared by `StopWatch(A1)`. Covering `output(k + 2)` enters `selected_source` (`remote.rs:121`: `Some(RoomResult::WatchReady { .. }) => !self.unadmitted.contains(key)`), returns `false`, **falsely strips `S1`, and replies `Unknown` to the brand-new `StartWatch`.**

*(In the real Browser UI, `commitWatch` generates a new UUID on replacements and closes the add selection after `WatchAddInterrupted`, so this primarily affects Core contract callers reusing `activity_id` across a deferred `StopWatch`.)*

---

## 3. What Passed Cleanly at `42db2be73`

- When no pre-existing confirmed pair touches `(provider, viewer)` / `(provider, service)` (and for `StartWatch` where no viewer has joined `A1` yet — even when unrelated `A2` has an admitted `S2` and a confirmed pair `(provider, viewer)`):
  - `output1` / covering `Sync` settles the first selection cleanly with `ReplyResult::Unknown`, leaves unrelated `A2` intact, and never revives `S1` on out-of-order `Sync` after rejoin.
  - Tracing the real Browser paths in `src/client/channel/session.ts` & `src/client/channel/stage.ts` (`commitWatch` → `stage.releaseHostWatch(candidate, false)` → `finishSelection` + `stop_watch`; `setWatchByteSource` on `AppPageMedia` → `page.stopMedia()` + `set_watch_byte_source(null)`): cleanup clears `binding.unadmitted`, unrelated `A2` recovers after rejoin, and both re-selection and the writer's next command succeed.
  - Existing `crates/core` `room_access` (31/31), `room_app_helper` (4/4), and `watch` (20/20) suites all passed locally at `42db2be73`.
