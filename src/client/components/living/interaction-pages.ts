import type { CopyKey } from "../../ui/copy";
import type { GlyphName } from "../../ui/icons";

export type InteractionPage = "voice" | "chat";
export const INTERACTION_PAGES: readonly InteractionPage[] = ["voice", "chat"];

/** Voice leads when the room has it; an explicit choice sticks, but voice never shows without a session. */
export function interactionPage(choice: InteractionPage | null, voiceAvailable: boolean): InteractionPage {
  if (!voiceAvailable) return "chat";
  return choice ?? "voice";
}

export function interactionToggle(voiceAvailable: boolean): { icon: GlyphName; cap: CopyKey } {
  return voiceAvailable ? { icon: "microphone", cap: "interaction.voice" } : { icon: "chat", cap: "interaction.open" };
}
