// 앱 전체가 같이 쓰는 것: 처음 불러온 샵 정보, 새로 고침 신호, 아래에서 올라오는 창, 짧은 알림.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Bootstrap, MenuItem, StaffMember } from "../../../shared/types.ts";
import { api, errorText } from "./api.ts";
import { navigate } from "./router.ts";

type Render = (close: () => void) => ReactNode;

interface Overlay {
  id: number;
  render: Render;
}

interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
}

export interface AppCtx {
  boot: Bootstrap;
  today: string;
  isOwner: boolean;
  /** 서비스하는 사람(담당으로 고를 수 있는 사람) */
  serviceStaff: StaffMember[];
  staffById: Map<number, StaffMember>;
  activeMenu: MenuItem[];
  menuById: Map<number, MenuItem>;
  reloadBoot: () => Promise<void>;
  /** 서버 자료가 바뀔 때마다 올라가는 숫자. 화면은 이 값이 바뀌면 다시 불러온다. */
  dataVersion: number;
  /** 무언가 바꾼 뒤 부른다. */
  refresh: () => void;
  toast: (text: string, kind?: "info" | "error") => void;
  /** 아래에서 올라오는 창을 연다. 휴대폰의 뒤로 가기로도 닫힌다. */
  open: (render: Render) => void;
  /** 열린 창을 모두 닫고 그 화면으로 간다. */
  go: (path: string) => void;
  /** 열린 창을 모두 닫는다. */
  closeAll: () => void;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("AppProvider 밖에서 썼어요.");
  return c;
}

export function AppProvider({ initial, children }: { initial: Bootstrap; children: ReactNode }) {
  const [boot, setBoot] = useState(initial);
  const [dataVersion, setDataVersion] = useState(0);
  const [overlays, setOverlays] = useState<Overlay[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const lastVersion = useRef(initial.version);
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;
  const afterClose = useRef<(() => void) | null>(null);

  const toast = useCallback((text: string, kind: "info" | "error" = "info") => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 4500 : 3000);
  }, []);

  const reloadBoot = useCallback(async () => {
    const b = await api<Bootstrap>("/bootstrap");
    lastVersion.current = b.version;
    setBoot(b);
  }, []);

  const sync = useCallback(async (force: boolean) => {
    try {
      const s = await api<{ version: number; today: string }>("/sync");
      setBoot((b) => (b.today === s.today ? b : { ...b, today: s.today }));
      if (force || s.version !== lastVersion.current) {
        lastVersion.current = s.version;
        setDataVersion((v) => v + 1);
      }
    } catch {
      if (force) setDataVersion((v) => v + 1);
    }
  }, []);

  const refresh = useCallback(() => {
    void sync(true);
  }, [sync]);

  // 15초마다, 앱으로 돌아올 때마다, 푸시 알림이 올 때마다 새 예약이 있는지 본다.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void sync(false);
    };
    const timer = setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    const onSw = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type === "sync") void sync(false);
      if (data?.type === "open" && data.url) {
        const u = new URL(data.url, location.origin);
        history.pushState(null, "", u.pathname + u.search);
        window.dispatchEvent(new PopStateEvent("popstate"));
        void sync(true);
      }
    };
    navigator.serviceWorker?.addEventListener("message", onSw);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
      navigator.serviceWorker?.removeEventListener("message", onSw);
    };
  }, [sync]);

  // 창은 기록(history)에 한 칸씩 쌓는다. 뒤로 가기를 누르면 맨 위 창이 닫힌다.
  useEffect(() => {
    if ((history.state as { overlay?: number } | null)?.overlay) history.replaceState(null, "");
    const onPop = (e: PopStateEvent) => {
      const keep = (e.state as { overlay?: number } | null)?.overlay ?? 0;
      setOverlays((o) => o.filter((x) => x.id <= keep));
      if (keep === 0 && afterClose.current) {
        const fn = afterClose.current;
        afterClose.current = null;
        fn();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const open = useCallback((render: Render) => {
    const id = ++seq.current;
    history.pushState({ overlay: id }, "");
    setOverlays((o) => [...o, { id, render }]);
  }, []);

  const closeOverlay = useCallback((id: number) => {
    if ((history.state as { overlay?: number } | null)?.overlay === id) history.back();
    else setOverlays((o) => o.filter((x) => x.id < id));
  }, []);

  const go = useCallback((path: string) => {
    const n = overlaysRef.current.length;
    if (!n) {
      navigate(path);
      return;
    }
    afterClose.current = () => navigate(path);
    history.go(-n);
  }, []);

  const closeAll = useCallback(() => {
    const n = overlaysRef.current.length;
    if (n) history.go(-n);
  }, []);

  const value = useMemo<AppCtx>(() => {
    const staffById = new Map(boot.staff.map((s) => [s.id, s]));
    const activeMenu = boot.menu.filter((m) => m.active);
    return {
      boot,
      today: boot.today,
      isOwner: boot.me.role === "owner",
      serviceStaff: boot.staff.filter((s) => s.active && s.doesService),
      staffById,
      activeMenu,
      menuById: new Map(boot.menu.map((m) => [m.id, m])),
      reloadBoot,
      dataVersion,
      refresh,
      toast,
      open,
      go,
      closeAll,
    };
  }, [boot, dataVersion, reloadBoot, refresh, toast, open, go, closeAll]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {overlays.map((o) => (
        <OverlayHost key={o.id} render={o.render} close={() => closeOverlay(o.id)} />
      ))}
      <div className="toast-wrap" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === "error" ? "error" : ""}`} role={t.kind === "error" ? "alert" : "status"}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

function OverlayHost({ render, close }: { render: Render; close: () => void }) {
  return <>{render(close)}</>;
}

/** 주소에서 자료를 불러온다. 서버 자료가 바뀌면(dataVersion) 다시 불러온다. */
export function useData<T>(path: string | null): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const { dataVersion } = useApp();
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ path: string | null; data: T | undefined; error: string | null; loading: boolean }>({
    path: null,
    data: undefined,
    error: null,
    loading: !!path,
  });
  useEffect(() => {
    if (!path) return;
    const ctrl = new AbortController();
    setState((s) => (s.path === path ? { ...s, loading: true } : { path, data: undefined, error: null, loading: true }));
    api<T>(path, { signal: ctrl.signal }).then(
      (data) => setState({ path, data, error: null, loading: false }),
      (err) => {
        if (!ctrl.signal.aborted) setState((s) => ({ ...s, path, error: errorText(err), loading: false }));
      },
    );
    return () => ctrl.abort();
  }, [path, dataVersion, nonce]);
  const same = state.path === path;
  return {
    data: same ? state.data : undefined,
    error: same ? state.error : null,
    loading: !same || state.loading,
    reload: () => setNonce((n) => n + 1),
  };
}

/** 버튼을 누르는 동안 한 번만 실행하고, 실패하면 알림을 띄운다. */
export function useAction(): { busy: boolean; run: <T>(fn: () => Promise<T>) => Promise<T | undefined> } {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      if (busyRef.current) return undefined;
      busyRef.current = true;
      setBusy(true);
      try {
        return await fn();
      } catch (err) {
        toast(errorText(err), "error");
        return undefined;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}
