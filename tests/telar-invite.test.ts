import { describe, expect, it } from "vitest";
import { roomLinkForSharing } from "../src/client/components/living/RoomInviteControls";

describe("the link shown in the room sidebar", () => {
  const urls = { canonicalUrl: "https://telar.test/r/1234", inviteUrl: "https://telar.test/r/1234#invite" };

  it("shares the regular address for an open room", () => {
    expect(roomLinkForSharing({ ...urls, codeEntryPolicy: "open" })).toBe(urls.canonicalUrl);
  });

  it("shares a valid invite for a private room or lets the host generate one", () => {
    expect(roomLinkForSharing({ ...urls, codeEntryPolicy: "private" })).toBe(urls.inviteUrl);
    expect(roomLinkForSharing({ ...urls, codeEntryPolicy: "private", inviteUrl: null })).toBeNull();
  });
});
