import { expect, it } from "vitest";
import { decodeClientMessage, decodeServerMessage } from "../src/shared/protocol";

it("requires a distinct idle-host request and identifies the automatic reply", () => {
  const request = { type: "request-idle-host" };
  expect(decodeClientMessage(JSON.stringify(request))).toEqual(request);
  const soloRequest = { ...request, onlyParticipant: true };
  expect(decodeClientMessage(JSON.stringify(soloRequest))).toEqual(soloRequest);
  const reply = { type: "host-handoff-offer", token: "a".repeat(43), idleOnly: true };
  expect(decodeServerMessage(JSON.stringify(reply))).toEqual(reply);
});
