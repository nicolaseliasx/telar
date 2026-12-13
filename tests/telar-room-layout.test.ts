import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CardLabel } from "../src/client/components/living/RoomCard";
import { RoomLinkChip, roomLinkLabel } from "../src/client/components/living/RoomLinkChip";
import { INTERACTION_PAGES, interactionPage, interactionToggle } from "../src/client/components/living/interaction-pages";
import { TelarBroadcast } from "../src/client/components/living/TelarBroadcast";
import { alignedPanelPoint } from "../src/client/components/living/panel-alignment";
import { shouldOpenRoomVoice, voiceActionAvailable } from "../src/client/room-voice/open-on-live";

vi.mock("react-dom", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-dom")>(),
  createPortal: () => null,
}));

describe("room sidebar layout", () => {
  const css = readFileSync("src/client/styles.css", "utf8");

  it("orders the sidebar as card, couch, then controls and notices", () => {
    expect(css).toMatch(/\.lr-room-sidebar\s*>\s*\.lr-deck\s*\{[^}]*order:\s*-2/);
    expect(css).toMatch(/\.lr-room-sidebar\s*>\s*:is\(\.lr-couch,\s*\.lr-room-interactions\)\s*\{[^}]*order:\s*-1/);
  });

  it("gives the video the pixels the compact sidebar frees", () => {
    expect(css).toMatch(/grid-template-columns:\s*clamp\(304px,\s*20vw,\s*320px\)\s+minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.lr-room-sidebar\s+\.lr-row\s*\{[^}]*padding:\s*8px 10px/);
  });

  it("lets the couch use the whole column so three people share one bench", () => {
    expect(css).toMatch(/\.lr-room-sidebar\s+\.lr-couch\s*\{[^}]*width:\s*100%/);
  });

  it("centers the identity card content", () => {
    expect(css).toMatch(/\.lr-room-sidebar\s+\.lr-host-personal-controls,\s*\.lr-room-sidebar\s+\.lr-viewer-personal-controls\s*\{[^}]*flex-direction:\s*column;\s*align-items:\s*center/);
  });

  it("centers the transmitting host's name above the room link", () => {
    expect(css).toMatch(/\.lr-room-sidebar\s+:is\(\.lr-host-summary-row,\s*\.lr-viewer-summary-row\)\s*\{[^}]*align-items:\s*center/);
  });

  it("puts the who-is-sharing pill beside the playback bar", () => {
    expect(css).toMatch(/\.lr-broadcast\s*\{[^}]*grid-area:\s*2 \/ 1/);
    expect(css).toMatch(/:has\(> \.lr-broadcast\) > \.lr-playback\s*\{\s*grid-area:\s*2 \/ 2/);
  });

  it("keeps the pill on one line and hides it together with the playback bar", () => {
    expect(css).toMatch(/\.lr-broadcast\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(css).toMatch(/\.lr-broadcast\s*\{[^}]*max-width:\s*calc\(100% - 16px\)/);
    expect(css).toMatch(/\.lr-tv-screen:has\(> \.lr-playback\.is-hidden\)\s*>\s*\.lr-broadcast\s*\{[^}]*opacity:\s*0/);
  });

  it("gives the voice and sharing blocks the card full width", () => {
    expect(css).toMatch(/\.lr-room-sidebar\s+:is\(\.lr-couch-footer\.has-action,\s*\.lr-host-share-controls\)\s*\{[^}]*width:\s*100%/);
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

  it("captions the link with a URL label above it", () => {
    const markup = renderToStaticMarkup(createElement(RoomLinkChip, { url: "https://telar.ncls.cc/s/AbC12" }));
    expect(markup).toContain("lr-card-label");
    expect(markup).toContain("URL da sala");
    expect(markup.indexOf("lr-card-label")).toBeLessThan(markup.indexOf("lr-link-chip"));
  });
});

describe("card labels", () => {
  it("renders a small uppercase caption with an icon", () => {
    const markup = renderToStaticMarkup(createElement(CardLabel, { icon: "user", label: "Nickname" }));
    expect(markup).toContain("lr-card-label");
    expect(markup.indexOf("<svg")).toBeLessThan(markup.indexOf("Nickname"));
    const css = readFileSync("src/client/styles.css", "utf8");
    expect(css).toMatch(/\.lr-card-label\s*\{[^}]*text-transform:\s*uppercase/);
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

describe("room voice controls in the single room", () => {
  it("lets the Host close voice only where closing is allowed", () => {
    expect(voiceActionAvailable({ host: true, joined: true, canClose: false })).toBe(false);
    expect(voiceActionAvailable({ host: true, joined: true, canClose: true })).toBe(true);
  });

  it("always keeps joining and leaving for everyone else", () => {
    expect(voiceActionAvailable({ host: true, joined: false, canClose: false })).toBe(true);
    expect(voiceActionAvailable({ host: false, joined: true, canClose: false })).toBe(true);
    expect(voiceActionAvailable({ host: false, joined: false, canClose: false })).toBe(true);
  });
});

describe("interactions panel size", () => {
  it("opens smaller than the generic floating window", () => {
    const source = readFileSync("src/client/components/living/FloatingPanel.tsx", "utf8");
    expect(source).toMatch(/PANEL_SIZE = \{ width: 340, height: 440 \}/);
  });
});

describe("interactions panel alignment", () => {
  const layout = { wide: true, sidebar: { left: 26 }, tv: { bottom: 596 }, panelHeight: 440, top: 12 };

  it("lines up with the side column and the TV bottom", () => {
    expect(alignedPanelPoint(layout)).toEqual({ x: 26, y: 156 });
  });

  it("never opens above the viewport margin", () => {
    expect(alignedPanelPoint({ ...layout, tv: { bottom: 300 } })).toEqual({ x: 26, y: 12 });
  });

  it("leaves narrow or unmeasured layouts to the default corner", () => {
    expect(alignedPanelPoint({ ...layout, wide: false })).toBeNull();
    expect(alignedPanelPoint({ ...layout, sidebar: null })).toBeNull();
    expect(alignedPanelPoint({ ...layout, tv: undefined })).toBeNull();
  });
});

describe("who-is-sharing pill", () => {
  const markup = renderToStaticMarkup(createElement(TelarBroadcast, { name: "Visitante", watching: true, onToggle: () => {} }));

  it("shows a LIVE badge before the sharer's name instead of the TV icon", () => {
    expect(markup).toContain('class="lr-live-badge"');
    expect(markup).toContain(">LIVE<");
    expect(markup.indexOf("lr-live-badge")).toBeLessThan(markup.indexOf(">Visitante<"));
    expect(markup.indexOf("lr-live-badge")).toBeLessThan(markup.indexOf("<svg"));
  });

  it("paints the badge red with white letters", () => {
    const css = readFileSync("src/client/styles.css", "utf8");
    expect(css).toMatch(/\.lr-live-badge\s*\{[^}]*background:\s*#e5/);
    expect(css).toMatch(/\.lr-live-badge\s*\{[^}]*color:\s*#fff/);
  });
});

describe("shared picture framing", () => {
  it.each(["ViewerPage", "HostPage"])("shows the whole shared screen on %s instead of cropping it", page => {
    const source = readFileSync(`src/client/pages/${page}.tsx`, "utf8");
    expect(source).not.toContain('objectFit: "cover"');
    expect(source).not.toContain('pictureFit="cover"');
  });
});
