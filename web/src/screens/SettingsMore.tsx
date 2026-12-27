// 설정 나머지: 시술 메뉴, 직원, 고객 명단 가져오기·내보내기, 이 기기 알림, 내 계정.

import { useEffect, useState } from "react";
import type { ImportRow, MenuItem, StaffMember } from "../../../shared/types.ts";
import { api, errorText } from "../lib/api.ts";
import { durationKo, phoneKo, won } from "../lib/format.ts";
import { fileToBase64 } from "../lib/image.ts";
import { disablePush, enablePush, isIos, pushEndpoint, pushState, type PushState } from "../lib/push.ts";
import { useAction, useApp } from "../lib/store.tsx";
import { Icon } from "../components/Icon.tsx";
import { Field, Notice, Sheet, SwitchRow } from "../components/ui.tsx";

// ------------------------------------------------------------------ 시술 메뉴

export function MenuSettings() {
  const app = useApp();
  const { run, busy } = useAction();
  const menu = [...app.boot.menu].sort((a, b) => a.sort - b.sort);
  const move = async (i: number, dir: -1 | 1) => {
    const ids = menu.map((m) => m.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    const ok = await run(() => api("/menu/reorder", { body: { ids } }));
    if (ok) await app.reloadBoot();
  };
  return (
    <>
      <div className="hint" style={{ margin: "0 4px 12px", fontSize: 14, color: "var(--text-3)" }}>
        ‘부르는 말’을 넣어 두면 “연장”, “펌”처럼 줄여 말해도 알아들어요.
      </div>
      <div className="list">
        {menu.map((m, i) => (
          <div key={m.id} className="row" style={{ opacity: m.active ? 1 : 0.5 }}>
            <button className="main" style={{ textAlign: "left" }} onClick={() => app.open((close) => <MenuEdit item={m} onClose={close} />)}>
              <div style={{ fontWeight: 600 }}>
                {m.name} {!m.active && <span className="badge">숨김</span>}
              </div>
              <div className="meta">
                {durationKo(m.durationMin)}
                {m.price != null ? ` · ${won(m.price)}` : ""}
                {m.webBookable ? "" : " · 웹 예약 안 받음"}
                {m.aliases ? ` · ${m.aliases}` : ""}
              </div>
            </button>
            <button className="icon-btn" aria-label="위로" disabled={i === 0 || busy} onClick={() => move(i, -1)}>
              <Icon name="up" />
            </button>
            <button className="icon-btn" aria-label="아래로" disabled={i === menu.length - 1 || busy} onClick={() => move(i, 1)}>
              <Icon name="down" />
            </button>
          </div>
        ))}
      </div>
      <button className="btn block" style={{ marginTop: 12 }} onClick={() => app.open((close) => <MenuEdit onClose={close} />)}>
        <Icon name="plus" /> 메뉴 추가
      </button>
    </>
  );
}

const DURATIONS = [10, 15, 20, 30, 40, 45, 50, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360];

function MenuEdit({ item, onClose }: { item?: MenuItem; onClose: () => void }) {
  const app = useApp();
  const { busy, run } = useAction();
  const [name, setName] = useState(item?.name ?? "");
  const [duration, setDuration] = useState(item?.durationMin ?? 60);
  const [price, setPrice] = useState(item?.price != null ? String(item.price) : "");
  const [retouch, setRetouch] = useState(item?.retouchDays != null ? String(item.retouchDays) : "");
  const [aliases, setAliases] = useState(item?.aliases ?? "");
  const [web, setWeb] = useState(item?.webBookable ?? true);
  const [active, setActive] = useState(item?.active ?? true);
  const durations = DURATIONS.includes(duration) ? DURATIONS : [...DURATIONS, duration].sort((a, b) => a - b);
  const save = async () => {
    const body = {
      name,
      durationMin: duration,
      price: price.trim() ? Number(price.replace(/\D/g, "")) : null,
      retouchDays: retouch.trim() ? Number(retouch.replace(/\D/g, "")) : null,
      aliases,
      webBookable: web,
      ...(item ? { active } : {}),
    };
    const ok = await run(() => (item ? api(`/menu/${item.id}`, { method: "PATCH", body }) : api("/menu", { body })));
    if (!ok) return;
    await app.reloadBoot();
    app.toast(item ? "메뉴를 고쳤어요." : "메뉴를 넣었어요.");
    onClose();
  };
  return (
    <Sheet
      title={item ? "메뉴 고치기" : "메뉴 추가"}
      onClose={onClose}
      tall
      footer={
        <button className="btn big primary block" disabled={!name.trim() || busy} onClick={save}>
          저장
        </button>
      }
    >
      <Field label="이름">
        <input className="input" value={name} placeholder="예: 속눈썹 연장" onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="input-row">
        <Field label="걸리는 시간">
          <select className="select" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {durations.map((d) => (
              <option key={d} value={d}>
                {durationKo(d)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="가격(원)">
          <input className="input num" inputMode="numeric" value={price} placeholder="비우면 안 보여요" onChange={(e) => setPrice(e.target.value)} />
        </Field>
      </div>
      <Field label="리터치 주기(일)" hint="지나면 고객 카드에 ‘리터치 시기’로 보여요. 예: 속눈썹 21, 반영구 30">
        <input className="input num" inputMode="numeric" value={retouch} onChange={(e) => setRetouch(e.target.value)} />
      </Field>
      <Field label="부르는 말" hint="쉼표로 나눠 적어요. 예: 연장, 속눈썹연장, 래쉬">
        <input className="input" value={aliases} onChange={(e) => setAliases(e.target.value)} />
      </Field>
      <div className="list">
        <SwitchRow title="웹 예약에서 받기" sub="끄면 예약 페이지에 가격만 보이고 신청은 못 해요." checked={web} onChange={setWeb} />
        {item && <SwitchRow title="쓰는 메뉴" sub="끄면 숨겨져요. 지난 예약 기록은 그대로예요." checked={active} onChange={setActive} />}
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ 직원

const COLORS = ["#c2410c", "#0f766e", "#7c3aed", "#be185d", "#1d4ed8", "#a16207"];

export function StaffSettings() {
  const app = useApp();
  return (
    <>
      <div className="hint" style={{ margin: "0 4px 12px", fontSize: 14, color: "var(--text-3)" }}>
        직원은 예약표와 고객 카드를 보고 예약을 넣을 수 있어요. 설정은 원장만 바꿔요. 직원이 넣은 예약은 원장 폰에 바로 알림이 가요.
      </div>
      <div className="list">
        {app.boot.staff.map((s) => (
          <button key={s.id} className="row" style={{ opacity: s.active ? 1 : 0.5 }} onClick={() => app.open((close) => <StaffEdit s={s} onClose={close} />)}>
            <span className="avatar" style={{ background: `${s.color}1f`, color: s.color }}>
              {s.name.slice(0, 1)}
            </span>
            <span className="main">
              <span style={{ display: "block", fontWeight: 600 }}>
                {s.name} {s.role === "owner" && <span className="badge accent">원장</span>} {!s.active && <span className="badge">꺼짐</span>}
              </span>
              <span className="meta" style={{ display: "block" }}>
                아이디 {s.login}
                {s.doesService ? "" : " · 시술 안 함"}
              </span>
            </span>
            <Icon name="right" className="chev" />
          </button>
        ))}
      </div>
      <button className="btn block" style={{ marginTop: 12 }} onClick={() => app.open((close) => <StaffEdit onClose={close} />)}>
        <Icon name="plus" /> 직원 추가
      </button>
    </>
  );
}

function StaffEdit({ s, onClose }: { s?: StaffMember; onClose: () => void }) {
  const app = useApp();
  const { busy, run } = useAction();
  const [name, setName] = useState(s?.name ?? "");
  const [login, setLogin] = useState(s?.login ?? "");
  const [password, setPassword] = useState("");
  const [color, setColor] = useState(s?.color ?? COLORS[app.boot.staff.length % COLORS.length]);
  const [doesService, setDoesService] = useState(s?.doesService ?? true);
  const [active, setActive] = useState(s?.active ?? true);
  const isMe = s?.id === app.boot.me.id;
  const save = async () => {
    const ok = await run(() =>
      s
        ? api(`/staff/${s.id}`, { method: "PATCH", body: { name, color, doesService, active, ...(password ? { password } : {}) } })
        : api("/staff", { body: { name, login, password, color, doesService } }),
    );
    if (!ok) return;
    await app.reloadBoot();
    app.toast(s ? "저장했어요." : `${name} 님을 넣었어요. 아이디와 비밀번호를 알려 주세요.`);
    onClose();
  };
  return (
    <Sheet
      title={s ? s.name : "직원 추가"}
      onClose={onClose}
      tall
      footer={
        <button className="btn big primary block" disabled={busy || !name.trim() || (!s && (!login.trim() || password.length < 8))} onClick={save}>
          저장
        </button>
      }
    >
      <Field label="이름">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {!s && (
        <Field label="아이디" hint="영문·숫자로 4자 이상">
          <input className="input" value={login} autoCapitalize="none" autoComplete="off" onChange={(e) => setLogin(e.target.value)} />
        </Field>
      )}
      <Field label={s ? "새 비밀번호 (바꿀 때만)" : "비밀번호"} hint="8자 이상. 바꾸면 그 직원의 로그인과 시리 주소가 끊겨요.">
        <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <div className="field">
        <span className="label">예약표 색</span>
        <div className="chips">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={color === c}
              onClick={() => setColor(c)}
              style={{ width: 40, height: 40, borderRadius: 20, background: c, boxShadow: color === c ? "0 0 0 3px #fff, 0 0 0 5px " + c : undefined }}
            />
          ))}
        </div>
      </div>
      <div className="list">
        <SwitchRow title="시술하는 사람" sub="켜면 예약 담당으로 고를 수 있고, 예약표에 자기 줄이 생겨요." checked={doesService} onChange={setDoesService} />
        {s && !isMe && <SwitchRow title="쓰는 계정" sub="끄면 바로 로그아웃되고 다시 들어올 수 없어요." checked={active} onChange={setActive} />}
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ 고객 명단

const STATUS_KO: Record<ImportRow["status"], string> = {
  new: "새로",
  duplicate_existing: "이미 있음",
  duplicate_in_file: "파일 안 중복",
  invalid: "못 읽음",
};

export function ImportExport() {
  const app = useApp();
  const { busy, run } = useAction();
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");

  const preview = async (body: { filename?: string; base64?: string; text?: string }) => {
    const res = await run(() => api<{ rows: ImportRow[] }>("/import/preview", { body }));
    if (res) setRows(res.rows);
  };
  const commit = async () => {
    if (!rows) return;
    const res = await run(() => api<{ added: number; skipped: number }>("/import/commit", { body: { rows } }));
    if (!res) return;
    app.toast(`${res.added}명을 가져왔어요.${res.skipped ? ` ${res.skipped}명은 건너뛰었어요.` : ""}`);
    app.refresh();
    setRows(null);
    setText("");
    setFileName("");
  };
  const counts = rows
    ? rows.reduce<Record<string, number>>((m, r) => {
        m[r.status] = (m[r.status] ?? 0) + 1;
        return m;
      }, {})
    : {};

  return (
    <>
      <div className="section-title">가져오기</div>
      <div className="card pad">
        <div style={{ fontSize: 15, color: "var(--text-2)", marginBottom: 12 }}>
          쓰던 프로그램에서 내려받은 엑셀(.xlsx)이나 CSV 파일을 고르거나, ‘이름 번호’ 줄을 붙여 넣으세요. 이미 있는 번호는 다시 넣지 않아요.
        </div>
        <label className="btn block">
          <Icon name="upload" /> {fileName || "파일 고르기"}
          <input
            type="file"
            accept=".csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              if (file.size > 5 * 1024 * 1024) {
                app.toast("5MB보다 작은 파일만 돼요.", "error");
                return;
              }
              setFileName(file.name);
              try {
                await preview({ filename: file.name, base64: await fileToBase64(file) });
              } catch (err) {
                app.toast(errorText(err), "error");
              }
            }}
          />
        </label>
        <div style={{ textAlign: "center", margin: "12px 0", color: "var(--text-3)", fontSize: 13 }}>또는</div>
        <textarea className="textarea" rows={4} value={text} placeholder={"김민지 010-1111-2222\n박서연 010-3333-4444"} onChange={(e) => setText(e.target.value)} />
        <button className="btn block" style={{ marginTop: 8 }} disabled={!text.trim() || busy} onClick={() => preview({ text })}>
          붙여 넣은 명단 보기
        </button>
      </div>

      {rows && (
        <div className="section">
          <div className="section-title">
            미리 보기 <span className="count">{rows.length}줄</span>
          </div>
          <div className="chips" style={{ marginBottom: 12 }}>
            {(Object.keys(STATUS_KO) as ImportRow["status"][])
              .filter((k) => counts[k])
              .map((k) => (
                <span key={k} className={`badge ${k === "new" ? "ok" : k === "invalid" ? "danger" : ""}`}>
                  {STATUS_KO[k]} {counts[k]}
                </span>
              ))}
          </div>
          <div className="card" style={{ overflowX: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>이름</th>
                  <th>번호</th>
                  <th>메모</th>
                  <th>상태</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 200).map((r, i) => (
                  <tr key={i} style={{ opacity: r.status === "new" ? 1 : 0.55 }}>
                    <td>{r.name || "—"}</td>
                    <td className="num">{r.phone ? phoneKo(r.phone) : "—"}</td>
                    <td>{r.memo}</td>
                    <td>
                      <span className={`badge ${r.status === "new" ? "ok" : r.status === "invalid" ? "danger" : ""}`}>{STATUS_KO[r.status]}</span>
                      {r.reason && <div style={{ fontSize: 12, color: "var(--text-3)" }}>{r.reason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > 200 && <div className="hint" style={{ padding: 8, fontSize: 13, color: "var(--text-3)" }}>앞 200줄만 보여요. 가져오기는 전부 해요.</div>}
          </div>
          <button className="btn big primary block" style={{ marginTop: 12 }} disabled={!counts.new || busy} onClick={commit}>
            {counts.new ? `새 고객 ${counts.new}명 가져오기` : "새로 넣을 고객이 없어요"}
          </button>
        </div>
      )}

      <div className="section">
        <div className="section-title">내보내기</div>
        <a className="btn block" href="/api/export/customers.csv" download>
          <Icon name="download" /> 고객 명단 CSV 받기
        </a>
        <div className="hint" style={{ marginTop: 8, fontSize: 13, color: "var(--text-3)" }}>
          엑셀에서 바로 열려요. 개인정보가 들어 있으니 다 쓴 파일은 지워 주세요.
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ 이 기기 알림

export function Notifications() {
  const app = useApp();
  const { busy, run } = useAction();
  const [state, setState] = useState<PushState | null>(null);
  useEffect(() => {
    pushState().then(setState, () => setState("unsupported"));
  }, []);
  const toggle = async (on: boolean) => {
    const ok = await run(async () => {
      if (on) await enablePush();
      else await disablePush();
      return true;
    });
    if (ok) app.toast(on ? "이 기기에서 새 예약 알림을 받아요." : "알림을 껐어요.");
    setState(await pushState().catch(() => "unsupported" as const));
  };
  if (!app.boot.features.push) {
    return <Notice icon="bell">서버에서 알림을 켜지 않았어요. 앱을 열 때마다 새 예약을 보여 줘요.</Notice>;
  }
  return (
    <>
      {state === "needs-install" && (
        <Notice kind="accent" icon="share">
          <strong>아이폰은 홈 화면에 추가해야 알림을 받아요.</strong>
          <ol className="steps">
            <li>사파리 아래쪽의 공유 버튼을 누르세요.</li>
            <li>‘홈 화면에 추가’를 누르세요.</li>
            <li>홈 화면의 두손 아이콘으로 열고 여기서 알림을 켜세요.</li>
          </ol>
        </Notice>
      )}
      {state === "unsupported" && <Notice icon="bell">이 브라우저는 알림을 받을 수 없어요. 크롬이나 삼성 인터넷으로 열어 주세요.</Notice>}
      {state === "denied" && <Notice kind="warn" icon="bell">알림이 막혀 있어요. 휴대폰 설정 › 알림에서 이 앱(또는 브라우저)의 알림을 허용해 주세요.</Notice>}
      {(state === "on" || state === "off") && (
        <div className="list">
          <SwitchRow
            title="새 예약 알림"
            sub="웹 예약 신청, 직원이 넣은 예약, 부재중 전화, 예약 취소를 바로 알려 줘요."
            checked={state === "on"}
            onChange={(v) => !busy && void toggle(v)}
          />
        </div>
      )}
      {!isIos() && state === "off" && (
        <div className="hint" style={{ marginTop: 12, fontSize: 13, color: "var(--text-3)" }}>
          브라우저 메뉴의 ‘홈 화면에 추가’(앱 설치)를 하면 앱처럼 바로 열려요.
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ 내 계정

export function Account() {
  const app = useApp();
  const { busy, run } = useAction();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = async () => {
    const endpoint = await pushEndpoint();
    const ok = await run(() => api("/me/password", { body: { current, next, pushEndpoint: endpoint } }));
    if (!ok) return;
    setCurrent("");
    setNext("");
    app.toast("비밀번호를 바꿨어요. 다른 기기는 로그아웃했어요. 시리를 쓰면 주소를 새로 만들어 주세요.");
  };
  const logout = async () => {
    await run(async () => {
      await disablePush().catch(() => {});
      await api("/auth/logout", { body: {} });
      return true;
    });
    location.href = "/app/";
  };
  return (
    <>
      <div className="list">
        <div className="row">
          <div className="main">
            <div className="title">{app.boot.me.name}</div>
            <div className="meta">
              아이디 {app.boot.me.login} · {app.boot.me.role === "owner" ? "원장" : "직원"}
            </div>
          </div>
        </div>
      </div>
      <div className="section">
        <div className="section-title">비밀번호 바꾸기</div>
        <Field label="지금 비밀번호">
          <input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="새 비밀번호" hint="8자 이상. 바꾸면 다른 기기는 로그아웃되고 시리 주소도 끊겨요.">
          <input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <button className="btn block" disabled={!current || next.length < 8 || busy} onClick={change}>
          <Icon name="key" /> 바꾸기
        </button>
      </div>
      <div className="section">
        <button className="btn block danger" onClick={logout} disabled={busy}>
          <Icon name="logout" /> 로그아웃
        </button>
      </div>
    </>
  );
}
