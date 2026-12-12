import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AppHeader } from "../src/client/components/living/Header";

vi.mock("react-dom", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-dom")>(),
  createPortal: () => null,
}));

it("renders only the connection status in the public room header", () => {
  vi.stubGlobal("document", { body: {} });
  try {
    const status = createElement("span", { role: "status" }, "Server connected");
    const markup = renderToStaticMarkup(createElement(AppHeader, { led: status }));
    expect(markup).toBe('<header class="lr-top lr-room-header"><span role="status">Server connected</span></header>');
  } finally {
    vi.unstubAllGlobals();
  }
});
