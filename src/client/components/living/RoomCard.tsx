import { Glyph, type GlyphName } from "../../ui/icons";

/** Small uppercase caption with an icon, used above the fields of the room card. */
export function CardLabel({ icon, label }: { icon: GlyphName; label: string }) {
  return <span className="lr-card-label"><Glyph name={icon} size={14} />{label}</span>;
}
