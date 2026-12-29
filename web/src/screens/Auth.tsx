// 로그인과 처음 샵 만들기.

import { useEffect, useRef, useState } from "react";
import { resumePush } from "../lib/push.ts";
import { api, errorText } from "../lib/api.ts";
import { queryParam } from "../lib/router.ts";
import { BrandMark, Icon } from "../components/Icon.tsx";
import { Field, Group, Loading, Notice } from "../components/ui.tsx";

interface AuthState {
  setupNeeded: boolean;
  signupOpen: boolean;
  shopTypes: { id: string; label: string }[];
}

export function Auth({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<AuthState | null>(null);
  const [mode, setMode] = useState<"login" | "setup">("login");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<AuthState>("/auth/state").then(
      (s) => {
        setState(s);
        // 가입 링크(?code=)로 열었으면 바로 가입 화면으로
        if (s.setupNeeded || queryParam("code")) setMode("setup");
      },
      (err) => setError(errorText(err)),
    );
  }, []);

  return (
    <div className="auth">
      <div className="brand">
        <div className="brand-mark">
          <BrandMark size={32} />
        </div>
        <div>
          <h1>두손</h1>
          <p>말로 넣는 1인 샵 예약표</p>
        </div>
      </div>
      {error && <Notice kind="danger" icon="alert">{error}</Notice>}
      {!state && !error && <Loading />}
      {state && mode === "login" && <Login onDone={onDone} onSetup={state.signupOpen ? () => setMode("setup") : undefined} />}
      {state && mode === "setup" && <Setup state={state} onDone={onDone} onLogin={state.setupNeeded ? undefined : () => setMode("login")} />}
    </div>
  );
}

function Login({ onDone, onSetup }: { onDone: () => void; onSetup?: () => void }) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/login", { body: { login, password } });
      void resumePush().catch(() => {});
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit}>
      <Field label="아이디">
        <input className="input" autoComplete="username" autoCapitalize="none" value={login} onChange={(e) => setLogin(e.target.value)} />
      </Field>
      <Field label="비밀번호" error={error}>
        <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <button className="btn big primary block" disabled={busy || !login || !password}>
        {busy ? "들어가는 중…" : "로그인"}
      </button>
      <p style={{ fontSize: 14, color: "var(--text-3)", marginTop: 16 }}>
        비밀번호를 잊었다면 원장님께 바꿔 달라고 하세요. 원장 비밀번호는 서버 관리자가 바꿀 수 있어요.
      </p>
      {onSetup && (
        <button type="button" className="btn ghost block" onClick={onSetup}>
          새 샵 만들기
        </button>
      )}
    </form>
  );
}

function Setup({ state, onDone, onLogin }: { state: AuthState; onDone: () => void; onLogin?: () => void }) {
  const [shopName, setShopName] = useState("");
  const [types, setTypes] = useState<string[]>([]);
  const [ownerName, setOwnerName] = useState("");
  const [phone, setPhone] = useState("");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState(queryParam("code") ?? "");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [brandName, setBrandName] = useState<string | null>(null);
  const latest = useRef("");
  const checkCode = async (value: string) => {
    const v = value.trim();
    latest.current = v;
    setCodeError(null);
    setBrandName(null);
    if (!v) return;
    try {
      const res = await api<{ brandName: string | null }>("/auth/signup-code", { body: { code: v } });
      if (latest.current === v) setBrandName(res.brandName);
    } catch (err) {
      if (latest.current === v) setCodeError(errorText(err));
    }
  };
  useEffect(() => {
    if (!state.setupNeeded && code) void checkCode(code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (id: string) => setTypes((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/signup", {
        body: { shopName, shopTypes: types, ownerName, phone: phone || null, login, password, ...(state.setupNeeded ? {} : { code }) },
      });
      // 아이폰은 홈 화면에 추가할 때 지금 주소를 저장하므로 다 쓴 코드를 지워 둔다.
      history.replaceState(history.state, "", location.pathname);
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit}>
      {!state.setupNeeded && (
        <Field label="가입 코드" hint="두손을 소개해 준 분에게 받은 코드예요." error={codeError}>
          <input
            className="input"
            value={code}
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="예: ABCD-2345"
            onChange={(e) => {
              setCode(e.target.value);
              latest.current = "";
              setCodeError(null);
              setBrandName(null);
            }}
            onBlur={() => void checkCode(code)}
          />
        </Field>
      )}
      {brandName && (
        <div style={{ marginBottom: 16 }}>
          <Notice kind="ok" icon="store">
            <strong>{brandName}</strong> 가맹점으로 가입해요. 본점 시술 메뉴가 그대로 들어가고, 나중에 바꿀 수 있어요.
          </Notice>
        </div>
      )}
      {!brandName && <p style={{ fontSize: 16, color: "var(--text-2)", marginTop: 0 }}>샵 이름과 하는 시술만 고르면 기본 메뉴를 만들어 드려요. 나중에 다 바꿀 수 있어요.</p>}
      <Field label="샵 이름" hint="문자 앞에 [샵 이름]으로 붙어요. 짧을수록 좋아요.">
        <input className="input" value={shopName} onChange={(e) => setShopName(e.target.value)} placeholder={brandName ? `예: ${brandName} 강남점` : "예: 지은래쉬"} />
      </Field>
      {!brandName && <Group label="하는 시술 (여러 개 골라도 돼요)">
        <div className="chips">
          {state.shopTypes.map((t) => (
            <button key={t.id} type="button" className="chip" aria-pressed={types.includes(t.id)} onClick={() => toggle(t.id)}>
              {types.includes(t.id) && <Icon name="check" size={16} />}
              {t.label}
            </button>
          ))}
        </div>
      </Group>}
      <Field label="원장님 이름">
        <input className="input" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} />
      </Field>
      <Field label="샵 전화번호 (선택)">
        <input className="input num" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="010-0000-0000" />
      </Field>
      <Field label="로그인 아이디" hint="영문·숫자로 4자 이상">
        <input className="input" autoComplete="username" autoCapitalize="none" value={login} onChange={(e) => setLogin(e.target.value)} />
      </Field>
      <Field label="비밀번호" hint="8자 이상">
        <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      {error && (
        <div style={{ marginBottom: 12 }}>
          <Notice kind="danger" icon="alert">{error}</Notice>
        </div>
      )}
      <button className="btn big primary block" disabled={busy || !shopName.trim() || !ownerName.trim() || !login.trim() || password.length < 8 || (!state.setupNeeded && !code.trim())}>
        {busy ? "만드는 중…" : "샵 만들기"}
      </button>
      {onLogin && (
        <button type="button" className="btn ghost block" style={{ marginTop: 8 }} onClick={onLogin}>
          이미 계정이 있어요
        </button>
      )}
    </form>
  );
}
