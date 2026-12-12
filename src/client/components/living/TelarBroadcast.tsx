import { useCopy } from "../../ui/copy";
import { Btn } from "./primitives";

/** Names who is sharing and lets a viewer stop (or resume) watching their screen. */
export function TelarBroadcast({ name, watching, onToggle }: { name: string; watching: boolean; onToggle: () => void }) {
  const { t } = useCopy();
  return (
    <div className="lr-broadcast lr-media-toolbar lr-media-controls" role="group" aria-label={t("telar.broadcasting", { name })}>
      <span className="lr-live-badge" aria-hidden="true">{t("telar.liveBadge")}</span>
      <span className="lr-broadcast-name" title={name}>{name}</span>
      <Btn id="viewer-stop-watching" icon={watching ? "eyeOff" : "eye"} hint={watching ? "hint-close" : "hint-details"}
        title={watching ? "telar.stopWatching" : "telar.resumeWatching"} pressed={!watching} onClick={onToggle} />
    </div>
  );
}
