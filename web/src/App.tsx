// 앱 틀: 로그인 확인 → 화면 + 아래 메뉴(오늘 | 예약표 | 가운데 큰 버튼 | 고객 | 설정).

import { useEffect, useState } from "react";
import type { Bootstrap, TodayData } from "../../shared/types.ts";
import { api, ApiError, errorText, UNAUTHORIZED_EVENT } from "./lib/api.ts";
import { navigate, useRoute } from "./lib/router.ts";
import { AppProvider, useApp, useData } from "./lib/store.tsx";
import { Icon, type IconName } from "./components/Icon.tsx";
import { startQuickInput } from "./components/QuickInput.tsx";
import { listenOnOpen } from "./lib/handsfree.ts";
import { ErrorBox, Loading } from "./components/ui.tsx";
import { Auth } from "./screens/Auth.tsx";
import { CustomerDetail, Customers } from "./screens/Customers.tsx";
import { Schedule } from "./screens/Schedule.tsx";
import { Settings } from "./screens/Settings.tsx";
import { Today } from "./screens/Today.tsx";

export function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [status, setStatus] = useState<"loading" | "auth" | "ready" | "error">("loading");
  const [error, setError] = useState("");

  const load = async () => {
    setStatus("loading");
    try {
      setBoot(await api<Bootstrap>("/bootstrap"));
      setStatus("ready");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setStatus("auth");
      else {
        setError(errorText(err));
        setStatus("error");
      }
    }
  };

  useEffect(() => {
    void load();
    const onUnauthorized = () => {
      setBoot(null);
      setStatus("auth");
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  if (status === "loading") {
    return (
      <div className="splash">
        <Loading />
      </div>
    );
  }
  if (status === "auth") return <Auth onDone={load} />;
  if (status === "error" || !boot) {
    return (
      <div className="auth">
        <ErrorBox text={error || "앱을 열지 못했어요."} onRetry={load} />
      </div>
    );
  }
  return (
    <AppProvider key={boot.me.id} initial={boot}>
      <Shell />
    </AppProvider>
  );
}

/**
 * 열자마자 듣기: '?listen=1'로 열었거나(홈 화면 아이콘 길게 누르기 › 말로 예약 넣기),
 * 이 기기에서 '열면 바로 듣기'를 켰으면 앱을 열거나 다시 앞으로 가져올 때 바로 받아 적기를 시작한다.
 * "하이 빅스비, 두손 열어줘"만으로 예약을 넣을 수 있게 하려는 것.
 */
function useListenOnOpen() {
  const app = useApp();
  useEffect(() => {
    const sheetOpen = () => !!document.querySelector(".sheet");
    const params = new URLSearchParams(location.search);
    if (params.get("listen") === "1" || listenOnOpen()) {
      if (params.has("listen")) {
        params.delete("listen");
        history.replaceState(history.state, "", location.pathname + (params.size ? `?${params}` : ""));
      }
      if (!sheetOpen()) startQuickInput(app);
    }
    let hiddenAt = 0;
    const onVisible = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (listenOnOpen() && hiddenAt && Date.now() - hiddenAt > 2000 && !sheetOpen()) startQuickInput(app);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function Shell() {
  useListenOnOpen();
  const route = useRoute();
  const today = useData<TodayData>("/today");
  const t = today.data;
  const pending = t ? t.pending.length + t.missedCalls.filter((m) => m.status === "open").length + t.inquiries.length : 0;

  let screen;
  let tab: "today" | "schedule" | "customers" | "settings" = "today";
  const customer = /^\/customers\/(\d+)$/.exec(route);
  if (route === "/" || route === "") {
    screen = <Today data={t} error={today.error} reload={today.reload} />;
  } else if (route.startsWith("/schedule")) {
    tab = "schedule";
    screen = <Schedule />;
  } else if (customer) {
    tab = "customers";
    screen = <CustomerDetail key={customer[1]} id={Number(customer[1])} />;
  } else if (route.startsWith("/customers")) {
    tab = "customers";
    screen = <Customers />;
  } else if (route.startsWith("/settings")) {
    tab = "settings";
    screen = <Settings section={route.split("/")[2] ?? null} />;
  } else {
    screen = <Redirect />;
  }

  return (
    <div className="app">
      <main>{screen}</main>
      <Nav tab={tab} pending={pending} />
    </div>
  );
}

function Redirect() {
  useEffect(() => navigate("/", { replace: true }), []);
  return null;
}

function Nav({ tab, pending }: { tab: string; pending: number }) {
  const app = useApp();
  const item = (id: string, path: string, icon: IconName, label: string, badge?: number) => (
    <button className="nav-item" aria-current={tab === id ? "page" : undefined} onClick={() => navigate(path)}>
      <Icon name={icon} />
      {label}
      {!!badge && <span className="dot num">{badge > 99 ? "99+" : badge}</span>}
    </button>
  );
  return (
    <nav className="nav" aria-label="메뉴">
      <div className="nav-inner">
        {item("today", "/", "home", "오늘", pending)}
        {item("schedule", "/schedule", "calendar", "예약표")}
        <button className="nav-center" aria-label="말로 예약 넣기" onClick={() => startQuickInput(app)}>
          <span className="mic">
            <Icon name="mic" />
          </span>
          예약 넣기
        </button>
        {item("customers", "/customers", "users", "고객")}
        {item("settings", "/settings", "sliders", "설정")}
      </div>
    </nav>
  );
}
