// 설정. 원장은 전부, 직원은 알림과 내 계정만.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { BranchSettings, MessageLog, WeekHours } from "../../../shared/types.ts";
import { smsBytes, smsCostWon, smsTypeOf, TEMPLATE_VARS } from "../../../shared/sms.ts";
import { describeHours, WEEKDAYS_KO } from "../../../shared/time.ts";
import { api } from "../lib/api.ts";
import { agoKo, phoneKo, won } from "../lib/format.ts";
import { navigate } from "../lib/router.ts";
import { useAction, useApp, useData } from "../lib/store.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { ConfirmSheet, ErrorBox, Field, Loading, Notice, ScreenHead, SwitchRow } from "../components/ui.tsx";
import { Account, ImportExport, MenuSettings, Notifications, StaffSettings } from "./SettingsMore.tsx";
import { FollowupSettings } from "./SettingsFollowup.tsx";
import { SignupCodes } from "./SettingsCodes.tsx";
import { VoiceSettings } from "./SettingsVoice.tsx";

type SectionId = "shop" | "hours" | "menu" | "booking" | "sms" | "missed" | "reminder" | "followup" | "staff" | "import" | "codes" | "voice" | "notify" | "account";

const SECTIONS: { id: SectionId; title: string; icon: IconName; owner: boolean }[] = [
  { id: "shop", title: "샵 정보", icon: "store", owner: true },
  { id: "hours", title: "영업시간", icon: "clock", owner: true },
  { id: "menu", title: "시술 메뉴", icon: "scissors", owner: true },
  { id: "booking", title: "웹 예약 페이지", icon: "globe", owner: true },
  { id: "missed", title: "부재중 문자", icon: "phoneMissed", owner: true },
  { id: "reminder", title: "전날 안내 문자", icon: "bell", owner: true },
  { id: "followup", title: "재방문 안내 문자", icon: "clock", owner: true },
  { id: "sms", title: "문자 발송·요금", icon: "message", owner: true },
  { id: "staff", title: "직원", icon: "users", owner: true },
  { id: "import", title: "고객 명단 가져오기·내보내기", icon: "upload", owner: true },
  { id: "codes", title: "가입 코드", icon: "ticket", owner: true },
  { id: "voice", title: "말로 부르기 (시리·빅스비)", icon: "mic", owner: false },
  { id: "notify", title: "이 기기 알림", icon: "bell", owner: false },
  { id: "account", title: "내 계정", icon: "user", owner: false },
];

export function Settings({ section }: { section: string | null }) {
  const { isOwner, boot } = useApp();
  const allowed = SECTIONS.filter((s) => (isOwner || !s.owner) && (s.id !== "codes" || boot.me.operator));
  const current = allowed.find((s) => s.id === section);
  if (current) return <SectionPage id={current.id} title={current.title} />;
  return <SettingsHome sections={allowed} />;
}

function SettingsHome({ sections }: { sections: typeof SECTIONS }) {
  const { boot, isOwner } = useApp();
  const s = boot.settings;
  const sub: Partial<Record<SectionId, string>> = s
    ? {
        shop: s.name,
        hours: describeHours(s.hours),
        menu: `${boot.menu.filter((m) => m.active).length}개`,
        booking: s.webBookingEnabled ? "받는 중" : "꺼짐",
        missed: s.missedCallEnabled ? "켜짐" : "꺼짐",
        reminder: s.reminderEnabled ? `켜짐 · ${s.reminderTime}` : "꺼짐",
        followup: s.followupOptout ? `${s.followupTime}에 보내요` : "수신거부 안내를 넣어야 보낼 수 있어요",
        codes: "가맹점과 다른 업체를 초대해요",
        staff: `${boot.staff.filter((x) => x.active).length}명`,
      }
    : {};
  const groups: { title: string; ids: SectionId[] }[] = isOwner
    ? [
        { title: "샵", ids: ["shop", "hours", "menu", "booking"] },
        { title: "문자", ids: ["missed", "reminder", "followup", "sms"] },
        { title: "사람", ids: ["staff", "import"] },
        ...(boot.me.operator ? [{ title: "운영", ids: ["codes"] as SectionId[] }] : []),
        { title: "이 기기", ids: ["voice", "notify", "account"] },
      ]
    : [{ title: "이 기기", ids: ["voice", "notify", "account"] }];
  return (
    <>
      <ScreenHead title="설정" sub={`${boot.me.name} · ${isOwner ? "원장" : "직원"}`} />
      <div className="screen-body">
        {groups.map((g) => (
          <div key={g.title} className="settings-group">
            <h3>{g.title}</h3>
            <div className="list">
              {g.ids
                .map((id) => sections.find((x) => x.id === id))
                .filter((x): x is (typeof SECTIONS)[number] => !!x)
                .map((x) => (
                  <button key={x.id} className="row" onClick={() => navigate(`/settings/${x.id}`)}>
                    <span className="ico">
                      <Icon name={x.icon} />
                    </span>
                    <span className="main">
                      <span style={{ display: "block", fontWeight: 600 }}>{x.title}</span>
                      {sub[x.id] && (
                        <span className="meta" style={{ display: "block" }}>
                          {sub[x.id]}
                        </span>
                      )}
                    </span>
                    <Icon name="right" className="chev" />
                  </button>
                ))}
            </div>
          </div>
        ))}
        {boot.features.smsProvider === "console" && isOwner && (
          <div style={{ marginTop: 24 }}>
            <Notice kind="warn" icon="alert">
              지금은 문자를 실제로 보내지 않는 시험 상태예요. 솔라피 키와 발신번호를 서버에 넣으면 보내져요.
            </Notice>
          </div>
        )}
      </div>
    </>
  );
}

function SectionPage({ id, title }: { id: SectionId; title: string }) {
  const back = () => navigate("/settings");
  const body: Record<SectionId, ReactNode> = {
    shop: <ShopInfo />,
    hours: <Hours />,
    menu: <MenuSettings />,
    booking: <WebBooking />,
    sms: <SmsSettings />,
    missed: <MissedCallSettings />,
    reminder: <ReminderSettings />,
    followup: <FollowupSettings />,
    staff: <StaffSettings />,
    import: <ImportExport />,
    codes: <SignupCodes />,
    voice: <VoiceSettings />,
    notify: <Notifications />,
    account: <Account />,
  };
  return (
    <>
      <ScreenHead title={title} back={back} />
      <div className="screen-body">{body[id]}</div>
    </>
  );
}

// ------------------------------------------------------------------ 설정 저장 도우미

type Patch = Partial<Omit<BranchSettings, "id" | "slug" | "timezone" | "bookingUrl" | "hookUrl">>;

export function useSettings() {
  const app = useApp();
  const { busy, run } = useAction();
  const save = async (patch: Patch, done = "저장했어요."): Promise<boolean> => {
    const ok = await run(() => api<BranchSettings>("/settings", { method: "PATCH", body: patch }));
    if (!ok) return false;
    await app.reloadBoot();
    app.toast(done);
    return true;
  };
  return { s: app.boot.settings!, save, busy };
}

export function SaveBar({ dirty, busy, onSave }: { dirty: boolean; busy: boolean; onSave: () => void }) {
  return (
    <div style={{ position: "sticky", bottom: "calc(var(--nav-h) + var(--safe-b) + 12px)", marginTop: 16, zIndex: 5 }}>
      <button className="btn big primary block" disabled={!dirty || busy} onClick={onSave} style={{ boxShadow: dirty ? "var(--shadow-md)" : undefined }}>
        {busy ? "저장하는 중…" : dirty ? "저장" : "저장됨"}
      </button>
    </div>
  );
}

function ShopInfo() {
  const { s, save, busy } = useSettings();
  const [name, setName] = useState(s.name);
  const [phone, setPhone] = useState(s.phone ? phoneKo(s.phone) : "");
  const [address, setAddress] = useState(s.address);
  const dirty = name !== s.name || phone !== (s.phone ? phoneKo(s.phone) : "") || address !== s.address;
  return (
    <>
      <Field label="샵 이름" hint="문자 맨 앞 [ ] 안과 예약 페이지 제목에 쓰여요. 짧을수록 문자 요금이 싸요.">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="샵 전화번호" hint="전날 안내 문자의 ‘변경은 ○○○’과 예약 페이지에 보여요.">
        <input className="input num" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <Field label="주소" hint="예약 페이지에 보여요.">
        <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <SaveBar dirty={dirty} busy={busy} onSave={() => save({ name, phone: phone || null, address })} />
    </>
  );
}

const ORDER = [1, 2, 3, 4, 5, 6, 0];

function Hours() {
  const { s, save, busy } = useSettings();
  const [hours, setHours] = useState<WeekHours>(s.hours);
  const [slot, setSlot] = useState(s.slotMinutes);
  const dirty = JSON.stringify(hours) !== JSON.stringify(s.hours) || slot !== s.slotMinutes;
  const setDay = (d: number, v: null | [string, string]) => setHours((h) => h.map((x, i) => (i === d ? v : x)));
  return (
    <>
      <div className="list">
        {ORDER.map((d) => {
          const h = hours[d];
          return (
            <div key={d} className="hours-row">
              <span className="wd" style={{ color: d === 0 ? "var(--danger)" : undefined }}>
                {WEEKDAYS_KO[d]}
              </span>
              {h ? (
                <>
                  <input className="input" type="time" value={h[0]} onChange={(e) => setDay(d, [e.target.value, h[1]])} aria-label={`${WEEKDAYS_KO[d]}요일 여는 시간`} />
                  <span className="muted">–</span>
                  <input className="input" type="time" value={h[1]} onChange={(e) => setDay(d, [h[0], e.target.value])} aria-label={`${WEEKDAYS_KO[d]}요일 닫는 시간`} />
                </>
              ) : (
                <span className="off">쉬는 날</span>
              )}
              <button className="btn sm ghost" onClick={() => setDay(d, h ? null : ["10:00", "20:00"])}>
                {h ? "쉬기" : "열기"}
              </button>
            </div>
          );
        })}
      </div>
      <div className="section">
        <Field label="예약 시간 간격" hint="웹 예약 페이지에서 고를 수 있는 시간 간격이에요.">
          <select className="select" value={slot} onChange={(e) => setSlot(Number(e.target.value))}>
            {[10, 15, 20, 30, 60].map((m) => (
              <option key={m} value={m}>
                {m}분마다
              </option>
            ))}
          </select>
        </Field>
      </div>
      <SaveBar dirty={dirty} busy={busy} onSave={() => save({ hours, slotMinutes: slot })} />
    </>
  );
}

export function CopyBox({ text, label }: { text: string; label: string }) {
  const { toast } = useApp();
  return (
    <div className="code-box">
      <span>{text}</span>
      <button
        className="btn sm"
        onClick={() =>
          navigator.clipboard?.writeText(text).then(
            () => toast(`${label}를 복사했어요.`),
            () => toast("복사하지 못했어요. 길게 눌러 복사해 주세요.", "error"),
          )
        }
      >
        <Icon name="copy" /> 복사
      </button>
    </div>
  );
}

function WebBooking() {
  const { s, save, busy } = useSettings();
  const [capacity, setCapacity] = useState(s.bookingCapacity);
  const [lead, setLead] = useState(s.bookingLeadMinutes);
  const [ahead, setAhead] = useState(s.bookingDaysAhead);
  const [notice, setNotice] = useState(s.bookingNotice);
  const dirty = capacity !== s.bookingCapacity || lead !== s.bookingLeadMinutes || ahead !== s.bookingDaysAhead || notice !== s.bookingNotice;
  const share = async () => {
    const data = { title: s.name, text: `${s.name} 예약`, url: s.bookingUrl };
    if (navigator.share) await navigator.share(data).catch(() => {});
    else await navigator.clipboard?.writeText(s.bookingUrl);
  };
  return (
    <>
      <div className="list">
        <SwitchRow
          title="웹 예약 받기"
          sub={s.webBookingEnabled ? "손님이 링크에서 시간을 골라 신청해요. 원장이 확정해야 예약이 돼요." : "꺼 두면 예약 페이지에 전화 안내만 보여요."}
          checked={s.webBookingEnabled}
          onChange={(v) => void save({ webBookingEnabled: v }, v ? "웹 예약을 켰어요." : "웹 예약을 껐어요.")}
        />
      </div>
      <div className="section">
        <div className="section-title">예약 링크</div>
        <CopyBox text={s.bookingUrl} label="예약 링크" />
        <div className="btn-row" style={{ marginTop: 8 }}>
          <a className="btn" href={s.bookingUrl} target="_blank" rel="noreferrer">
            <Icon name="link" /> 열어 보기
          </a>
          <button className="btn" onClick={share}>
            <Icon name="share" /> 보내기
          </button>
        </div>
        <div className="hint" style={{ marginTop: 8, fontSize: 13, color: "var(--text-3)" }}>
          인스타그램 소개, 카카오 채널, 네이버 플레이스에 이 링크를 걸어 두세요. 손님은 앱 설치나 가입 없이 예약해요.
        </div>
      </div>
      <div className="section">
        <Field label="같은 시간에 받을 수 있는 손님 수">
          <select className="select" value={capacity} onChange={(e) => setCapacity(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}명
              </option>
            ))}
          </select>
        </Field>
        <Field label="최소 몇 시간 전까지 받을까요">
          <select className="select" value={lead} onChange={(e) => setLead(Number(e.target.value))}>
            {[0, 30, 60, 120, 180, 360, 720, 1440].map((n) => (
              <option key={n} value={n}>
                {n === 0 ? "바로" : n < 60 ? `${n}분 전` : n === 1440 ? "하루 전" : `${n / 60}시간 전`}
              </option>
            ))}
          </select>
        </Field>
        <Field label="며칠 앞까지 받을까요">
          <select className="select" value={ahead} onChange={(e) => setAhead(Number(e.target.value))}>
            {[7, 14, 21, 30, 60, 90].map((n) => (
              <option key={n} value={n}>
                {n}일
              </option>
            ))}
          </select>
        </Field>
        <Field label="예약 페이지 안내문" hint="예: 주차는 건물 뒤편, 예약 10분 전 도착 부탁드려요.">
          <textarea className="textarea" rows={3} value={notice} maxLength={1000} onChange={(e) => setNotice(e.target.value)} />
        </Field>
      </div>
      <SaveBar dirty={dirty} busy={busy} onSave={() => save({ bookingCapacity: capacity, bookingLeadMinutes: lead, bookingDaysAhead: ahead, bookingNotice: notice })} />
    </>
  );
}

/** 문자 문구 고치기: 넣을 수 있는 값, 실제 미리보기, 길이와 요금 */
export function TemplateEditor({
  value,
  onChange,
  vars,
  preview: previewReq,
}: {
  value: string;
  onChange: (v: string) => void;
  vars: string[];
  /** 미리보기를 다른 곳에서 받을 때(예: 재방문 안내는 광고 표시까지 붙인 모양) */
  preview?: { path: string; body: Record<string, unknown> };
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const reqKey = JSON.stringify(previewReq ?? null);
  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api<{ text: string }>(previewReq?.path ?? "/settings/preview", { body: { ...previewReq?.body, template: value }, signal: ctrl.signal }).then(
        (r) => setPreview(r.text),
        () => {},
      );
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, reqKey]);
  const insert = (key: string) => {
    const el = ref.current;
    const token = `{${key}}`;
    if (!el) return onChange(value + token);
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const text = preview ?? "";
  const bytes = smsBytes(text);
  const type = smsTypeOf(text);
  return (
    <div className="field">
      <textarea ref={ref} className="textarea" rows={3} value={value} aria-label="보낼 문구" maxLength={2000} onChange={(e) => onChange(e.target.value)} />
      <div className="var-chips">
        {TEMPLATE_VARS.filter((v) => vars.includes(v.key)).map((v) => (
          <button key={v.key} type="button" onClick={() => insert(v.key)} title={v.desc}>
            + {v.key}
          </button>
        ))}
      </div>
      {preview !== null && (
        <div className="sms-preview" style={{ marginTop: 12 }}>
          {text}
          <span className="cost">
            {type === "SMS" ? "단문" : "장문"} · {bytes}바이트 · 한 통 {smsCostWon(text)}원{type === "SMS" ? " (90바이트 넘으면 장문 45원)" : ""}
          </span>
          {/\{[가-힣A-Za-z]+\}/.test(text) && <span className="cost" style={{ color: "var(--danger)" }}>{"{ }"} 안의 이름이 틀렸어요. 아래 버튼으로 넣어 주세요.</span>}
        </div>
      )}
    </div>
  );
}

function MissedCallSettings() {
  const app = useApp();
  const { s, save, busy } = useSettings();
  const [tpl, setTpl] = useState(s.missedCallTemplate);
  const rotate = useAction();
  return (
    <>
      <div className="list">
        <SwitchRow
          title="부재중 전화에 예약 링크 보내기"
          sub="시술 중 못 받은 휴대폰 번호에 1분 안에, 같은 번호에는 하루 한 번만 보내요."
          checked={s.missedCallEnabled}
          onChange={(v) => void save({ missedCallEnabled: v }, v ? "부재중 문자를 켰어요." : "부재중 문자를 껐어요.")}
        />
      </div>
      <div className="section">
        <div className="section-title">보낼 문구</div>
        <TemplateEditor value={tpl} onChange={setTpl} vars={["샵이름", "예약링크", "매장번호"]} />
        {tpl !== s.missedCallTemplate && (
          <button className="btn primary block" disabled={busy} onClick={() => save({ missedCallTemplate: tpl })}>
            문구 저장
          </button>
        )}
      </div>
      <div className="section">
        <div className="section-title">전화 연결 방법</div>
        <div className="card pad">
          <ol className="steps">
            <li>통신사 부가서비스에서 <strong>‘무응답 착신전환’</strong>을 가상번호로 걸어 두세요.</li>
            <li>가상번호 서비스(콜백·부재중 알림을 주는 곳)에서 전화가 오면 아래 주소로 알리게 설정하세요. 걸려 온 번호를 phone 또는 from 값으로 보내면 돼요.</li>
            <li>설정이 끝나면 다른 폰으로 전화를 걸어 받지 말고 끊어 보세요. 1분 안에 문자가 오면 연결된 거예요.</li>
          </ol>
          <div style={{ marginTop: 12 }}>
            <CopyBox text={s.hookUrl} label="연결 주소" />
          </div>
          <div className="hint" style={{ marginTop: 8, fontSize: 13, color: "var(--text-3)" }}>
            이 주소를 아는 사람은 부재중 기록을 넣을 수 있어요. 밖으로 새었다면 바꿔 주세요.
          </div>
          <button
            className="btn sm ghost"
            style={{ marginTop: 4 }}
            disabled={rotate.busy}
            onClick={() =>
              app.open((close) => (
                <ConfirmSheet
                  title="연결 주소를 바꿀까요?"
                  body="지금 주소는 바로 못 쓰게 돼요. 가상번호 서비스에 새 주소를 다시 넣어야 해요."
                  confirmLabel="바꾸기"
                  danger
                  onClose={close}
                  onConfirm={async () => {
                    close();
                    const ok = await rotate.run(() => api("/settings/rotate-hook", { body: {} }));
                    if (ok) {
                      await app.reloadBoot();
                      app.toast("연결 주소를 바꿨어요.");
                    }
                  }}
                />
              ))
            }
          >
            <Icon name="refresh" /> 주소 바꾸기
          </button>
        </div>
        <div className="hint" style={{ marginTop: 8, fontSize: 13, color: "var(--text-3)" }}>
          아직 연결하지 못했다면 오늘 화면 맨 아래 ‘부재중 전화 직접 넣기’로 같은 문자를 보낼 수 있어요.
        </div>
      </div>
      <ExcludedNumbers />
    </>
  );
}

function ExcludedNumbers() {
  const app = useApp();
  const { data, error, reload } = useData<{ id: number; phone: string; label: string }[]>("/excluded-numbers");
  const { busy, run } = useAction();
  const [phone, setPhone] = useState("");
  const [label, setLabel] = useState("");
  const add = async () => {
    const ok = await run(() => api("/excluded-numbers", { body: { phone, label } }));
    if (!ok) return;
    setPhone("");
    setLabel("");
    reload();
    app.toast("문자를 보내지 않을 번호에 넣었어요.");
  };
  return (
    <div className="section">
      <div className="section-title">문자를 보내지 않을 번호</div>
      <div className="hint" style={{ margin: "-4px 4px 8px", fontSize: 13, color: "var(--text-3)" }}>
        가족, 거래처, 택배처럼 예약 링크를 받을 필요 없는 번호예요.
      </div>
      {error && <ErrorBox text={error} onRetry={reload} />}
      {data && data.length > 0 && (
        <div className="list" style={{ marginBottom: 12 }}>
          {data.map((x) => (
            <div key={x.id} className="row">
              <div className="main">
                <div style={{ fontWeight: 600 }} className="num">
                  {phoneKo(x.phone)}
                </div>
                {x.label && <div className="meta">{x.label}</div>}
              </div>
              <button
                className="btn sm ghost"
                disabled={busy}
                onClick={async () => {
                  const ok = await run(() => api(`/excluded-numbers/${x.id}`, { method: "DELETE" }));
                  if (ok) reload();
                }}
              >
                빼기
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="input-row">
        <input className="input num" inputMode="tel" placeholder="010-0000-0000" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="번호" />
        <input className="input" placeholder="누구 (예: 엄마)" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="누구" />
      </div>
      <button className="btn block" style={{ marginTop: 8 }} disabled={!phone.trim() || busy} onClick={add}>
        <Icon name="plus" /> 넣기
      </button>
    </div>
  );
}

function ReminderSettings() {
  const { s, save, busy } = useSettings();
  const [time, setTime] = useState(s.reminderTime);
  const [tpl, setTpl] = useState(s.reminderTemplate);
  const dirty = time !== s.reminderTime || tpl !== s.reminderTemplate;
  return (
    <>
      <div className="list">
        <SwitchRow
          title="예약 전날 안내 문자"
          sub="확정된 내일 예약에만 보내요. 취소한 예약에는 보내지 않아요."
          checked={s.reminderEnabled}
          onChange={(v) => void save({ reminderEnabled: v }, v ? "전날 안내를 켰어요." : "전날 안내를 껐어요.")}
        />
      </div>
      <div className="section">
        <Field label="보내는 시각" hint="이 시각 뒤에 넣은 내일 예약은 방금 잡은 예약이라 보내지 않아요.">
          <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
        <div className="section-title">보낼 문구</div>
        <TemplateEditor value={tpl} onChange={setTpl} vars={["샵이름", "고객이름", "날짜", "시간", "시술", "매장번호", "예약링크"]} />
      </div>
      <SaveBar dirty={dirty} busy={busy} onSave={() => save({ reminderTime: time, reminderTemplate: tpl })} />
    </>
  );
}

function SmsSettings() {
  const app = useApp();
  const { s, save, busy } = useSettings();
  const [sender, setSender] = useState(s.smsSender ? phoneKo(s.smsSender) : "");
  const [tpl, setTpl] = useState(s.confirmTemplate);
  const [to, setTo] = useState("");
  const test = useAction();
  const dirty = sender !== (s.smsSender ? phoneKo(s.smsSender) : "") || tpl !== s.confirmTemplate;
  const month = app.today.slice(0, 7);
  const log = useData<{ items: MessageLog[]; count: number; sentCount: number; testCount: number; totalCostWon: number }>(`/messages?month=${month}`);

  const sendTest = async () => {
    const res = await test.run(() => api<{ ok: boolean; test?: boolean; error?: string }>("/sms/test", { body: { to } }));
    if (!res) return;
    if (res.test) app.toast("시험 상태라 문자가 나가지 않았어요. 솔라피를 연결하면 보내져요.", "error");
    else if (res.ok) app.toast("시험 문자를 보냈어요.");
    else app.toast(res.error ?? "보내지 못했어요.", "error");
    log.reload();
  };

  return (
    <>
      {app.boot.features.smsProvider === "console" && (
        <div style={{ marginBottom: 16 }}>
          <Notice kind="warn" icon="alert">
            지금은 문자를 실제로 보내지 않아요(시험 상태). 서버에 솔라피 키를 넣으면 보내져요.
          </Notice>
        </div>
      )}
      <Field label="발신번호" hint="솔라피에 등록한 번호여야 해요. 비워 두면 서버에 정한 공용 번호로 보내요.">
        <input className="input num" inputMode="tel" value={sender} placeholder="02-000-0000" onChange={(e) => setSender(e.target.value)} />
      </Field>
      <div className="list" style={{ marginBottom: 16 }}>
        <SwitchRow
          title="웹 예약 확정 때 문자 보내기"
          sub="확인 카드의 ‘확정 문자 보내기’가 처음부터 켜져 있어요."
          checked={s.confirmSmsDefault}
          onChange={(v) => void save({ confirmSmsDefault: v })}
        />
      </div>
      <div className="section-title">확정 문자 문구</div>
      <TemplateEditor value={tpl} onChange={setTpl} vars={["샵이름", "고객이름", "날짜", "시간", "시술", "매장번호", "예약링크"]} />
      <SaveBar dirty={dirty} busy={busy} onSave={() => save({ smsSender: sender || null, confirmTemplate: tpl })} />

      <div className="section">
        <div className="section-title">시험 발송</div>
        <div className="input-row">
          <input className="input num" inputMode="tel" placeholder="받을 번호" value={to} onChange={(e) => setTo(e.target.value)} aria-label="받을 번호" />
          <button className="btn" style={{ flex: "0 0 auto" }} disabled={!to.trim() || test.busy} onClick={sendTest}>
            보내기
          </button>
        </div>
      </div>

      <div className="section">
        <div className="section-title">
          이번 달 문자 <span className="count">{month.replace("-", "년 ")}월</span>
        </div>
        {log.error && <ErrorBox text={log.error} onRetry={log.reload} />}
        {!log.data ? (
          !log.error && <Loading />
        ) : (
          <>
            <div className="stat-row">
              <div className="stat">
                <div className="v">{log.data.sentCount}</div>
                <div className="k">보낸 문자</div>
              </div>
              <div className="stat">
                <div className="v">{log.data.count - log.data.sentCount - log.data.testCount}</div>
                <div className="k">실패</div>
              </div>
              {log.data.testCount > 0 && (
                <div className="stat">
                  <div className="v">{log.data.testCount}</div>
                  <div className="k">시험(안 나감)</div>
                </div>
              )}
              <div className="stat">
                <div className="v">{won(log.data.totalCostWon)}</div>
                <div className="k">요금(부가세 별도)</div>
              </div>
            </div>
            {log.data.items.length > 0 && (
              <div className="list" style={{ marginTop: 12 }}>
                {log.data.items.slice(0, 50).map((m) => (
                  <div key={m.id} className="row" style={{ alignItems: "flex-start" }}>
                    <div className="main">
                      <div className="meta">
                        {KIND_KO[m.kind]} · <span className="num">{phoneKo(m.toPhone)}</span> · {agoKo(m.createdAt, app.today, app.boot.branch.timezone)}
                      </div>
                      <div style={{ fontSize: 14, color: "var(--text-2)" }}>{m.body}</div>
                      {m.error && <div style={{ fontSize: 13, color: "var(--danger)" }}>{m.error}</div>}
                    </div>
                    <span className={`badge ${m.status === "sent" ? "" : m.status === "test" ? "warn" : "danger"}`}>{m.status === "sent" ? `${m.costWon}원` : m.status === "test" ? "안 나감" : "실패"}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

const KIND_KO: Record<MessageLog["kind"], string> = {
  missed_call: "부재중",
  reminder: "전날 안내",
  confirm: "확정",
  followup: "재방문 안내",
  manual: "직접",
  test: "시험",
};
