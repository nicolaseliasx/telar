import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PlaybackControlsView } from "../src/client/components/living/PlaybackControls";

it("keeps audio, window and sharing controls without opening playback settings in Telar", () => {
  const noop = vi.fn();
  const controls = {
    allowLocalPause: false,
    paused: false, hasAudio: true, canPlay: true, theaterMode: false,
    audio: { level: 1, muted: false, boostAvailable: true },
    fullscreen: { supported: true, ready: true, active: false },
    picture: { active: false, supported: false, failed: false, toggle: async () => {} },
    togglePlayback: noop, toggleFullscreen: noop, toggleMute: noop, setLevel: noop, onToggleTheater: noop,
    showSettings: false,
    settings: { preview: { autoPause: true, onChange: noop } },
    overlayAction: createElement("button", { disabled: true }, "Telar"),
  };
  const markup = renderToStaticMarkup(createElement(PlaybackControlsView, controls));
  expect(markup).not.toContain("Pause on this device");
  expect(markup).toContain('type="range"');
  expect(markup).toContain("Fullscreen");
  expect(markup).toContain('<button disabled="">Telar</button>');
  expect(markup).not.toContain("Playback settings");
  expect(renderToStaticMarkup(createElement(PlaybackControlsView, { ...controls, overlayAction: undefined })))
    .not.toContain('class="lr-playback-view"');
  expect(renderToStaticMarkup(createElement(PlaybackControlsView, { ...controls, showSettings: true })))
    .toContain("Playback settings");
});
