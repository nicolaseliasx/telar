import { useEffect, useRef, useState } from "react";
import { Glyph } from "../../ui/icons";
import { useCopy } from "../../ui/copy";
import { Tooltip } from "./Tooltip";
import { CardLabel } from "./RoomCard";

/** The address of the room being viewed, without query or fragment. */
export function currentRoomUrl(): string {
  return window.location.origin + window.location.pathname;
}

/** The easy part of a room address: its path, or the host name for the main room. */
export function roomLinkLabel(url: string): string {
  const { pathname, hostname } = new URL(url);
  return pathname === "/" ? hostname : pathname;
}

export function RoomLinkChip({ url }: { url: string }) {
  const { t, vis } = useCopy();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  async function copy() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(url);
      setState("copied");
    } catch {
      setState("failed");
    }
    timer.current = window.setTimeout(() => setState("idle"), 1500);
  }

  const feedback = state === "copied" ? t("common.copied") : state === "failed" ? t("common.copyFailed") : "";
  return (<>
    <CardLabel icon="link" label={t("telar.roomUrl")} />
    <span className="lr-lcd lr-link-chip" role="group" aria-label={`${t("telar.roomLink")} ${url}`}>
      <span className="lr-link-chip-text" dir="ltr" title={url}>{roomLinkLabel(url)}</span>
      <Tooltip kind={state === "failed" ? "copy-failed" : "hint-copy-code"}
        tone={state === "copied" ? "live" : state === "failed" ? "bad" : "off"}
        motion={state === "idle" ? "demo" : "still"}
        text={vis ? undefined : feedback || t("common.copy")}>
        <button type="button" aria-label={feedback || t("common.copy")}
          onClick={event => { if (event.detail !== 0) event.currentTarget.blur(); void copy(); }}>
          <Glyph name={state === "copied" ? "check" : state === "failed" ? "alert" : "copy"} size={16} draw="lcd-copy" />
        </button>
      </Tooltip>
      <span className="visually-hidden" role="status" aria-live="polite">{feedback}</span>
    </span>
  </>);
}
