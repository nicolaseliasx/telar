import { useRef, useState } from "react";
import { readStoredDisplayName } from "../lib/display-name";
import { readPreferredQuality } from "../lib/quality-preference";
import { captureBrowserSource } from "../media/quality";
import type { CopyKey } from "../ui/copy";
import { HostPage } from "./HostPage";
import { ViewerPage } from "./ViewerPage";

export default function TelarRoomPage({ roomId, viewerGrant, endpoint }: {
  roomId: string;
  viewerGrant?: string;
  endpoint: string;
}) {
  const [capture, setCapture] = useState<MediaStream | null>(null);
  const [choosing, setChoosing] = useState(false);
  const choosingRef = useRef(false);
  const [notice, setNotice] = useState<CopyKey | null>(null);

  async function chooseScreen(): Promise<void> {
    if (choosingRef.current) return;
    choosingRef.current = true;
    setChoosing(true);
    setNotice(null);
    try {
      setCapture(await captureBrowserSource(readPreferredQuality(), "browser"));
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "NotAllowedError")) {
        setNotice("telar.captureFailed");
      }
    } finally {
      choosingRef.current = false;
      setChoosing(false);
    }
  }

  if (capture) {
    return <HostPage roomInteractionsAvailable singleRoom={{
      roomId,
      endpoint,
      capture,
      finish: (message) => {
        capture.getTracks().forEach(track => track.stop());
        setNotice(message ?? null);
        setCapture(null);
      },
    }} />;
  }
  return <ViewerPage roomId={roomId} viewerGrant={viewerGrant} initialDisplayName={readStoredDisplayName() ?? "Visitante"}
    singleRoom={{ choosing, notice, start: () => void chooseScreen() }} />;
}
