import assert from "node:assert/strict";
import { test } from "node:test";
import { callMessage, reconcileCall, watchedChannel } from "./call.mjs";

test("publishes one link per call, persists its key and retires it when both rooms empty", async () => {
  const actions = [];
  let key = 0;
  let canRetire = false;
  const service = {
    newKey: () => `link-${++key}`,
    save: async () => {},
    publish: async room => actions.push(`publish:${room.key}`),
    vacated: async () => {},
    clear: async room => actions.push(`clear:${room.key}`),
    retire: async key => { actions.push(`retire:${key}`); return canRetire; },
  };
  let state = { active: null, emptySince: null, retiring: [] };
  await reconcileCall(state, true, 100, service);
  state = JSON.parse(JSON.stringify(state));
  await reconcileCall(state, true, 200, service);
  assert.equal(state.active.key, "link-1");

  await reconcileCall(state, false, 300, service);
  await reconcileCall(state, true, 400, service);
  await reconcileCall(state, false, 500, service);
  await reconcileCall(state, false, 60_500, service);
  assert.equal(state.active, null);
  assert.deepEqual(state.retiring, ["link-1"]);
  assert.equal(actions.filter(action => action === "clear:link-1").length, 1);

  canRetire = true;
  await reconcileCall(state, true, 60_600, service);
  assert.deepEqual(state.retiring, []);
  assert.equal(state.active.key, "link-2");
});

test("keeps an occupied legacy room and shortens its link after the room empties", async () => {
  const state = { active: { key: "d-legacy" }, emptySince: null, retiring: [] };
  const published = [];
  let telarRoomEmpty = false;
  const service = {
    newKey: async () => "s/aBc12",
    save: async () => {},
    publish: async room => published.push(room.key),
    retire: async () => telarRoomEmpty,
  };
  await reconcileCall(state, true, 100, service);
  telarRoomEmpty = true;
  await reconcileCall(state, true, 200, service);
  assert.deepEqual(published, ["d-legacy", "s/aBc12"]);
});

test("republishes the same link when people return before the grace period ends", async () => {
  // Discord drops a voice status as soon as the channel empties.
  let status = null;
  let announced = false;
  const service = {
    newKey: async () => "s/aBc12",
    save: async () => {},
    publish: async room => { if (!announced) { status = room.key; announced = true; } },
    vacated: async () => { announced = false; },
    clear: async () => {},
    retire: async () => true,
  };
  const state = { active: null, emptySince: null, retiring: [] };
  await reconcileCall(state, true, 100, service);
  await reconcileCall(state, false, 200, service);
  status = null;
  await reconcileCall(state, true, 300, service);
  assert.equal(status, "s/aBc12");
});

test("watches listed channels of the home guild and every channel of open guilds", () => {
  const scope = { guildID: "home", channelIDs: ["a"], openGuildIDs: ["open"] };
  assert.equal(watchedChannel({ id: "a", guildId: "home" }, scope), true);
  assert.equal(watchedChannel({ id: "b", guildId: "home" }, scope), false);
  assert.equal(watchedChannel({ id: "b", guildId: "open" }, scope), true);
  assert.equal(watchedChannel({ id: "a", guildId: "other" }, scope), false);
});

test("announces the link in the call chat as a short invitation", () => {
  assert.equal(callMessage("https://telar.ncls.cc/s/AbC12"), "tela ai: https://telar.ncls.cc/s/AbC12");
});
