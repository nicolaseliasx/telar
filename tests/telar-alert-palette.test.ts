import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Comic } from "../src/client/components/living/Comic";

it("lets the stage theme color the preview warning while retaining its status tone", () => {
  const markup = renderToStaticMarkup(createElement(Comic, { kind: "preview-paused" }));
  expect(markup).toContain('data-comic-theme="stage"');
  expect(markup).toContain('data-comic-tone="warn"');
  expect(markup).toContain('fill="var(--comic-stage-surface, #0d1526)"');
  expect(markup).toContain('fill="var(--comic-tv-screen, #16233c)"');
});
