import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ApiError,
  authenticateSiteAccess,
  getRuntimeCapabilities,
  getSiteAccess,
  type SiteAccessStatus,
} from "./lib/api";
import { DisplayNamePrompt } from "./components/living/DisplayNamePrompt";
import { readStoredDisplayName } from "./lib/display-name";
import { viewerGrantSchema, type RuntimeCapabilities } from "../shared/protocol";
import {
  parseAppRoute,
  readViewerRoute,
  remembersHostRoom,
  watchViewerInvites,
  takeClientLaunchBootstrap,
  watchClientActivation,
  isClientActivated,
  type ViewerRoute,
} from "./lib/session";
import { AppHeader } from "./components/living/Header";
import { Btn, Pill } from "./components/living/primitives";
import { Comic, type ComicKind } from "./components/living/Comic";
import { LoadingStatus } from "./components/living/WaitingStatus";
import { Glyph } from "./ui/icons";
import { applyLaunchCopy, useCopy } from "./ui/copy";
import { consoleLanguage } from "./locales";
import { initTheme } from "./ui/theme";
import { debugError, installBrowserDebug, withBrowserDebug } from "./lib/debug";

const GuidePreviewPage = import.meta.env.DEV
  ? lazy(() => import("./pages/GuidePreviewPage").then(module => ({ default: module.GuidePreviewPage })))
  : null;

const TooltipPreviewPage = import.meta.env.DEV
  ? lazy(() => import("./pages/TooltipPreviewPage").then((module) => ({ default: module.TooltipPreviewPage })))
  : null;

const StatusPreviewPage = import.meta.env.DEV
  ? lazy(() => import("./pages/StatusPreviewPage").then((module) => ({ default: module.StatusPreviewPage })))
  : null;
const PlaybackPreviewPage = import.meta.env.DEV
  ? lazy(() => import("./pages/PlaybackPreviewPage").then((module) => ({ default: module.PlaybackPreviewPage })))
  : null;

const appRoute = parseAppRoute(window.location.pathname);
const clientLaunchBootstrap =
  appRoute.kind === "host" || appRoute.kind === "viewer"
    ? takeClientLaunchBootstrap()
    : null;
initTheme(clientLaunchBootstrap?.presentation?.theme,
  clientLaunchBootstrap?.presentation?.explicit?.includes("theme") ?? false);
if (clientLaunchBootstrap?.presentation) {
  applyLaunchCopy(clientLaunchBootstrap.presentation,
    clientLaunchBootstrap.presentation.explicit?.includes("copy") ?? false);
}
const clientAccessBootstrap = clientLaunchBootstrap?.accessToken ?? null;
const initialViewerRoute = appRoute.kind === "viewer" ? readViewerRoute() : null;
const hostPageModule =
  appRoute.kind === "host" ? import("./pages/HostPage") : null;
const joinPageModule =
  appRoute.kind === "join" ? import("./pages/JoinPage") : null;
const viewerPageModule =
  appRoute.kind === "viewer" ? import("./pages/ViewerPage") : null;
const appLauncherPageModule =
  appRoute.kind === "client" ? import("./pages/AppLauncherPage") : null;
const HostPage = lazy(async () => ({
  default: (await (hostPageModule ?? import("./pages/HostPage"))).HostPage,
}));
const JoinPage = lazy(async () => ({
  default: (await (joinPageModule ?? import("./pages/JoinPage"))).JoinPage,
}));
const ViewerPage = lazy(async () => ({
  default: (await (viewerPageModule ?? import("./pages/ViewerPage")))
    .ViewerPage,
}));
const AppLauncherPage = lazy(async () => ({
  default: (await (
    appLauncherPageModule ?? import("./pages/AppLauncherPage")
  )).AppLauncherPage,
}));
const SITE_ACCESS_RENEWAL_INTERVAL_MS = 60 * 60 * 1_000;
const TelarRoomPage = lazy(() => import("./pages/TelarRoomPage"));

type AccessState =
  | { kind: "checking" }
  | { kind: "ready"; renewalRequired: boolean }
  | { kind: "required"; error: string | null }
  | { kind: "unavailable"; message: string };

function stateFromStatus(status: SiteAccessStatus): AccessState {
  return !status.required || status.authenticated
    ? { kind: "ready", renewalRequired: status.required }
    : { kind: "required", error: null };
}

function readableError(error: unknown, t: (key: "gate.connectFailed") => string): string {
  return error instanceof ApiError ? error.message : t("gate.connectFailed");
}

export function App() {
  const { lang, vis } = useCopy();
  const launchedByClient = useSyncExternalStore(watchClientActivation, isClientActivated);
  useEffect(installBrowserDebug, []);
  useEffect(() => {
    if (appRoute.kind !== "client" && !launchedByClient) return;
    const controller = new AbortController();
    void import("./native/client")
      .then(({ notifyNativePresentation }) =>
        notifyNativePresentation(consoleLanguage(lang, vis), controller.signal))
      .catch(() => undefined);
    return () => controller.abort();
  }, [lang, vis, launchedByClient]);

  return (
    <RouteBoundary>
      <Suspense fallback={<RouteLoader />}>
        <AppRoute />
      </Suspense>
    </RouteBoundary>
  );
}

// A page chunk that fails to load (offline, stale deploy) throws during render;
// without this the root unmounts to a blank page with no way back.
class RouteBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    debugError("app", "route-failed", error);
  }

  render(): ReactNode {
    return this.state.failed ? (
      <StaticRoute
        comic="warning"
        titleKey="gate.unavailableRoute"
        action="reload"
      />
    ) : (
      this.props.children
    );
  }
}

function AppRoute() {
  const [viewerRoute, setViewerRoute] = useState(initialViewerRoute);
  const [telarRoom, setTelarRoom] = useState<{ roomId: string; viewerGrant?: string; endpoint: string } | null | undefined>(undefined);
  const [telarLookupFailed, setTelarLookupFailed] = useState(false);
  useEffect(() => {
    if (appRoute.kind === "viewer") return watchViewerInvites(setViewerRoute);
  }, []);
  useEffect(() => {
    if (appRoute.kind === "client" || window.location.pathname.startsWith("/__")) return;
    const controller = new AbortController();
    const pathname = window.location.pathname;
    const shortRoom = pathname.startsWith("/s/");
    const linkRoom = shortRoom || pathname.startsWith("/sala/");
    const endpoint = shortRoom ? `/api/telar${pathname}`
      : linkRoom ? `/api/telar/${pathname.slice("/sala/".length)}` : "/api/telar";
    void fetch(endpoint, { signal: controller.signal }).then(async (response) => {
      if (response.status === 404 && !linkRoom) return null;
      if (!response.ok) throw new Error("Could not open Telar room");
      const { roomId, viewerGrant } = await response.json();
      if (typeof roomId !== "string" || !/^[1-9][0-9]{3}$/.test(roomId)) {
        throw new Error("Invalid Telar room");
      }
      return { roomId, viewerGrant: linkRoom ? viewerGrantSchema.parse(viewerGrant) : undefined, endpoint };
    }).then((room) => {
      if (controller.signal.aborted) return;
      if (room && !linkRoom && (window.location.pathname !== "/" || window.location.hash)) {
        window.history.replaceState(null, "", "/");
      }
      setTelarRoom(room);
    }).catch(() => {
      if (!controller.signal.aborted) setTelarLookupFailed(true);
    });
    return () => controller.abort();
  }, []);
  if (PlaybackPreviewPage && window.location.pathname === "/__playback-preview") {
    return <PlaybackPreviewPage />;
  }
  if (GuidePreviewPage && window.location.pathname === "/__guide-preview") {
    return <GuidePreviewPage />;
  }
  if (StatusPreviewPage && window.location.pathname === "/__status-preview") {
    return <StatusPreviewPage />;
  }
  if (TooltipPreviewPage && window.location.pathname === "/__tooltip-preview") {
    return <TooltipPreviewPage />;
  }
  if (appRoute.kind === "client") {
    return <AppLauncherPage />;
  }
  if (!window.location.pathname.startsWith("/__")) {
    if (telarLookupFailed) return <StaticRoute comic="warning" titleKey="gate.unavailableRoute" action="reload" />;
    if (telarRoom === undefined) return <RouteLoader />;
    if (telarRoom) return <TelarRoomPage {...telarRoom} />;
  }
  if (appRoute.kind === "viewer" && viewerRoute) {
    return viewerRoute.viewerGrant ? (
      <ViewerEntry
        key={viewerRoute.viewerGrant}
        route={viewerRoute}
      />
    ) : (
      <SiteAccessGate key={viewerRoute.invalidGrant ? "invalid" : "code"}
        surface="viewer" viewerRoute={viewerRoute} />
    );
  }
  if (appRoute.kind === "host") {
    return <SiteAccessGate surface="host" />;
  }
  if (appRoute.kind === "join") {
    return <SiteAccessGate surface="join" />;
  }
  return appRoute.kind === "malformed-room" ? (
    <StaticRoute
      comic="room-code-invalid"
      titleKey="gate.malformed"
      hintKey="gate.malformedHint"
      action="join"
    />
  ) : (
    <StaticRoute comic="warning" titleKey="gate.unavailableRoute" />
  );
}

function RouteLoader() {
  return (
    <div className="lr-app">
      <AppHeader atHome={appRoute.kind === "host"} homeHref={appRoute.kind === "client" ? "/client" : undefined} />
      <main className="lr-join">
        <LoadingStatus label="common.loading" />
      </main>
    </div>
  );
}

function ViewerEntry({ route }: { route: ViewerRoute }) {
  const launchedByClient = useSyncExternalStore(watchClientActivation, isClientActivated);
  const [name, setName] = useState(readStoredDisplayName);
  const opensAsHost = remembersHostRoom(route.roomId);
  useEffect(() => {
    if (opensAsHost) window.location.replace("/");
  }, [opensAsHost]);
  if (opensAsHost) return <LoadingStatus label="common.loading" />;
  if (!name && !launchedByClient) {
    return <DisplayNamePrompt onSave={setName} onCancel={() => window.location.assign("/join")} />;
  }
  return (
    <ViewerPage {...route} initialDisplayName={name ?? undefined}
      launchedByClient={launchedByClient} />
  );
}

function StaticRoute({
  comic,
  titleKey,
  hintKey,
  action,
}: {
  comic: ComicKind;
  titleKey: "gate.malformed" | "gate.unavailableRoute";
  hintKey?: "gate.malformedHint";
  action?: "join" | "reload";
}) {
  const { t, vis } = useCopy();
  return (
    <div className="lr-app">
      <AppHeader />
      <main className="lr-join">
        <div className="lr-join-panel">
          <Comic kind={comic} theme="paper" tone="bad" />
          {vis ? null : (
            <div className="lr-access-text">
              <h1>{t(titleKey)}</h1>
              {hintKey ? <p>{t(hintKey)}</p> : null}
            </div>
          )}
          <span className="visually-hidden" role="alert">
            {hintKey ? [t(titleKey), t(hintKey)].join("\n") : t(titleKey)}
          </span>
          {action === "join" ? (
            <Btn
              icon="door"
              title="join.title"
              cap="join.title"
              hint="hint-join-go"
              onClick={() => window.location.assign(withBrowserDebug("/join"))}
            />
          ) : action === "reload" ? (
            <Btn
              icon="refresh"
              title="common.refresh"
              cap="common.refresh"
              hint="page-refresh"
              onClick={() => window.location.reload()}
            />
          ) : null}
        </div>
      </main>
    </div>
  );
}

function SiteAccessGate({
  surface,
  viewerRoute,
}: {
  surface: "host" | "join" | "viewer";
  viewerRoute?: ViewerRoute;
}) {
  const { t, vis } = useCopy();
  const launchedByClient = useSyncExternalStore(watchClientActivation, isClientActivated);
  const [access, setAccess] = useState<AccessState>({ kind: "checking" });
  const [capabilities, setCapabilities] =
    useState<RuntimeCapabilities | null>(null);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function loadAccess(password?: string) {
    return Promise.all([
      password ? authenticateSiteAccess(password) : getSiteAccess(),
      surface === "host" ? getRuntimeCapabilities() : Promise.resolve(null),
    ]);
  }

  useEffect(() => {
    let active = true;
    void loadAccess(clientAccessBootstrap ?? undefined).then(
      ([status, nextCapabilities]) => {
        if (!active) return;
        setCapabilities(nextCapabilities);
        const next = stateFromStatus(status);
        setAccess(
          next.kind === "required" && viewerRoute?.invalidGrant
            ? { kind: "required", error: t("viewer.msg.invalidInvite") }
            : next,
        );
      },
      (error: unknown) => {
        if (!active) return;
        // A rejected bootstrap credential is an access problem, not an outage:
        // the passphrase form is the recovery, not a retry of the same token.
        setAccess(
          error instanceof ApiError && error.status === 401
            ? { kind: "required", error: t("gate.expired") }
            : { kind: "unavailable", message: readableError(error, t) },
        );
      },
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (access.kind !== "ready" || !access.renewalRequired) {
      return;
    }
    let active = true;
    let checking = false;
    const timer = window.setInterval(() => {
      if (checking) {
        return;
      }
      checking = true;
      void getSiteAccess()
        .then((status) => {
          if (active && (!status.required || !status.authenticated)) {
            setAccess(stateFromStatus(status));
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (active) {
            checking = false;
          }
        });
    }, SITE_ACCESS_RENEWAL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [access]);

  async function retry(): Promise<void> {
    setAccess({ kind: "checking" });
    try {
      const [status, nextCapabilities] = await loadAccess();
      setCapabilities(nextCapabilities);
      setAccess(stateFromStatus(status));
    } catch (error) {
      setAccess({ kind: "unavailable", message: readableError(error, t) });
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const submittedPassword = password;
    setPassword("");
    if (!submittedPassword) {
      setAccess({ kind: "required", error: t("gate.hint") });
      return;
    }

    setSubmitting(true);
    try {
      const [status, nextCapabilities] = await loadAccess(submittedPassword);
      setCapabilities(nextCapabilities);
      setAccess(stateFromStatus(status));
    } catch (error) {
      setAccess(
        error instanceof ApiError && error.status === 401
          ? { kind: "required", error: t("gate.wrong") }
          : { kind: "unavailable", message: readableError(error, t) },
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (access.kind === "ready") {
    if (surface === "viewer" && viewerRoute) {
      return (
        <ViewerEntry route={viewerRoute} />
      );
    }
    if (surface === "join") {
      return <JoinPage />;
    }
    return (
      <HostPage
        roomInteractionsAvailable={capabilities?.roomInteractions === true}
        roomReactionIds={capabilities?.roomReactionIds}
        hostRoomSessionAvailable={capabilities?.hostRoomSession === true}
        launchedByClient={launchedByClient}
        sfuAvailable={capabilities?.sfu === true}
        sfuOnly={capabilities?.sfuOnly === true}
        natPredictionAvailable={capabilities?.natPrediction === true}
        onAuthorizationRequired={() =>
          setAccess({ kind: "required", error: t("gate.expired") })
        }
      />
    );
  }

  return (
    <div className="lr-app">
      <AppHeader atHome={surface === "host"} />
      <main className="lr-join">
        {access.kind === "checking" ? (
          <LoadingStatus label="gate.checking" />
        ) : access.kind === "unavailable" ? (
          <div className="lr-join-panel">
            <Comic kind="signal-failed" theme="paper" />
            {vis ? (
              <span className="visually-hidden" role="alert">{access.message}</span>
            ) : (
              <div className="lr-access-text">
                <h1>{t("gate.unavailable")}</h1>
                <p role="alert">{access.message}</p>
              </div>
            )}
            <Btn icon="refresh" title="common.retry" cap="common.retry" hint="signal-connecting" hintTone="off" hintMotion="demo" onClick={() => void retry()} />
          </div>
        ) : (
          <form className="lr-join-panel" onSubmit={(event) => void submit(event)}>
            <Comic kind="site-access" theme="paper" />
            {vis ? null : (
              <div className="lr-access-text">
                <h1>{t("gate.title")}</h1>
                <p>{t("gate.hint")}</p>
              </div>
            )}
            <span className="lr-input" style={{ minWidth: 240 }}>
              <Glyph name="key" size={17} />
              <input
                type="password"
                value={password}
                disabled={submitting}
                autoComplete="current-password"
                autoFocus
                aria-label={t("gate.password")}
                placeholder={vis ? "····" : t("gate.password")}
                onChange={(event) => setPassword(event.target.value)}
              />
            </span>
            {access.error ? (
              <Pill icon="alert" tone="bad" label={access.error} alert comic="access-denied" />
            ) : null}
            <Btn
              icon="arrowRight"
              title="gate.submit"
              cap="gate.submit"
              tone="primary"
              type="submit"
              hint="hint-password"
              disabled={submitting}
            />
          </form>
        )}
      </main>
    </div>
  );
}
