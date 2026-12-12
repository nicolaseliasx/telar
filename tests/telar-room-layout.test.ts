import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { RoomLinkChip, roomLinkLabel } from "../src/client/components/living/RoomLinkChip";
import { INTERACTION_PAGES, interactionPage, interactionToggle } from "../src/client/components/living/interaction-pages";
import { shouldOpenRoomVoice } from "../src/client/room-voice/open-on-live";

vi.mock("react-dom", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-dom")>(),
  createPortal: () => null,
}));

describe("room sidebar layout", () => {
  const css = readFileSync("src/client/styles.css", "utf8");

  it("leads the sidebar with the couch instead of pushing the deck first", () => {
    expect(css).not.toMatch(/\.lr-room-sidebar\s*>\s*\.lr-deck\s*\{[^}]*order:\s*-1/);
    expect(css).toMatch(/\.lr-room-sidebar\s*>\s*:is\(\.lr-couch,\s*\.lr-room-interactions\)\s*\{[^}]*order:\s*-1/);
  });

  it("gives the video the pixels the compact sidebar frees", () => {
    expect(css).toMatch(/grid-template-columns:\s*clamp\(240px,\s*20vw,\s*320px\)\s+minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.lr-room-sidebar\s+\.lr-row\s*\{[^}]*padding:\s*8px 10px/);
  });

  it("keeps the room link chip in the LCD palette", () => {
    expect(css).toMatch(/\.lr-lcd\s*\{[^}]*background:\s*var\(--lcd\)/);
    expect(css).toMatch(/\.lr-lcd\s*\{[^}]*font-size:\s*24px/);
  });
});

describe("room link chip", () => {
  it("labels short, custom and main-room links by their easiest part", () => {
    expect(roomLinkLabel("https://telar.ncls.cc/s/AbC12")).toBe("/s/AbC12");
    expect(roomLinkLabel("https://telar.ncls.cc/sala/teste-a?x=1#h")).toBe("/sala/teste-a");
    expect(roomLinkLabel("https://telar.ncls.cc/")).toBe("telar.ncls.cc");
  });

  it("renders the label with a copy button in the LCD chip", () => {
    const markup = renderToStaticMarkup(createElement(RoomLinkChip, { url: "https://telar.ncls.cc/s/AbC12" }));
    expect(markup).toContain('class="lr-lcd lr-link-chip"');
    expect(markup).toContain("/s/AbC12");
    expect(markup).toContain("<button");
  });
});

describe("interaction panel pages", () => {
  it("puts voice first and opens on it when room voice exists", () => {
    expect(INTERACTION_PAGES).toEqual(["voice", "chat"]);
    expect(interactionPage(null, true)).toBe("voice");
    expect(interactionPage(null, false)).toBe("chat");
  });

  it("keeps a deliberate choice but never shows voice without a voice session", () => {
    expect(interactionPage("chat", true)).toBe("chat");
    expect(interactionPage("voice", false)).toBe("chat");
  });

  it("calls the opener Voice with a microphone only when voice is available", () => {
    expect(interactionToggle(true)).toEqual({ icon: "microphone", cap: "interaction.voice" });
    expect(interactionToggle(false)).toEqual({ icon: "chat", cap: "interaction.open" });
  });
});

describe("opening room voice when the Host goes live", () => {
  const ready = { live: true, connected: true, hasRoom: true, requested: false };

  it("opens once voice is reachable during a share", () => {
    expect(shouldOpenRoomVoice(ready)).toBe(true);
  });

  it("waits for the share, the connection and the voice room", () => {
    expect(shouldOpenRoomVoice({ ...ready, live: false })).toBe(false);
    expect(shouldOpenRoomVoice({ ...ready, connected: false })).toBe(false);
    expect(shouldOpenRoomVoice({ ...ready, hasRoom: false })).toBe(false);
  });

  it("does not reopen a room the Host already opened or closed in this share", () => {
    expect(shouldOpenRoomVoice({ ...ready, requested: true })).toBe(false);
  });
});
