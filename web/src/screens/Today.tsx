// 오늘: 확인할 것(초안·웹 신청·부재중 전화·문의)을 먼저, 그다음 오늘 예약을 시간 순서로.

import { useEffect, useState } from "react";
import type { Inquiry, MissedCall, Reservation, TodayData } from "../../../shared/types.ts";
import { formatDateKo, localNow, splitDateTime } from "../../../shared/time.ts";
import { isMobile, normalizePhone } from "../../../shared/phone.ts";
import { api } from "../lib/api.ts";
import { agoKo, dateKo, phoneKo, timeKo, timeParts } from "../lib/format.ts";
import { clearQuery, queryParam } from "../lib/router.ts";
import { useAction, useApp, type AppCtx } from "../lib/store.tsx";
import { BookingCard } from "../components/BookingCard.tsx";
import { Icon, type IconName } from "../components/Icon.tsx";
import { openReservation, STATUS_BADGE } from "../components/ReservationSheet.tsx";
import { ErrorBox, Field, Loading, ScreenHead, Sheet } from "../components/ui.tsx";
import { STATUS_LABEL } from "../../../shared/types.ts";

/** 지점 시각으로 지금(1분마다 다시 그린다) */
export function useNow(tz: string): ReturnType<typeof localNow> {
  const [now, setNow] = useState(() => localNow(tz));
  useEffect(() => {
    const t = setInterval(() => setNow(localNow(tz)), 30_000);
    return () => clearInterval(t);
  }, [tz]);
  return now;
}

const FIELD_KO: Record<string, string> = { name: "이름", date: "날짜", time: "시간", service: "시술" };

export function Today({ data, error, reload }: { data: TodayData | undefined; error: string | null; reload: () => void }) {
  const app = useApp();
  const { boot, today } = app;
  const now = useNow(boot.branch.timezone);

  // 푸시 알림을 눌러 들어오면(?r=예약번호) 그 예약을 연다.
  useEffect(() => {
    const r = Number(queryParam("r"));
    if (r) {
      clearQuery();
      openReservation(app, r);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openCalls = data?.missedCalls.filter((m) => m.status === "open") ?? [];
  const tasks = (data?.pending.length ?? 0) + openCalls.length + (data?.inquiries.length ?? 0);
  const active = data?.reservations.filter((r) => r.status !== "cancelled") ?? [];
  const next = active.find((r) => r.status === "confirmed" && r.startAt && r.startAt >= now.dateTime);

  return (
    <>
      <ScreenHead title="오늘" sub={`${boot.branch.name} · ${formatDateKo(today)}`} />
      <div className="screen-body">
        {error && !data && <ErrorBox text={error} onRetry={reload} />}
        {!data && !error && <Loading />}
        {data && (
          <>
            <div className="today-hero">
              <div className="big">
                예약 <strong className="num">{active.length}건</strong>
                {next ? (
                  <>
                    {" "}
                    · 다음 <strong>{timeKo(next.startAt)}</strong> {next.customerName}
                  </>
                ) : active.length ? (
                  " · 남은 예약 없음"
                ) : null}
              </div>
            </div>

            {tasks > 0 && (
              <div className="section">
                <div className="section-title">
                  확인이 필요해요 <span className="count">{tasks}</span>
                </div>
                <div className="list">
                  {data.pending.map((r) => (
                    <PendingItem key={`r${r.id}`} r={r} app={app} />
                  ))}
                  {openCalls.map((m) => (
                    <MissedCallItem key={`m${m.id}`} m={m} />
                  ))}
                  {data.inquiries.map((q) => (
                    <InquiryItem key={`q${q.id}`} q={q} />
                  ))}
                </div>
              </div>
            )}

            <div className="section">
              <div className="section-title">오늘 예약</div>
              {data.reservations.length === 0 ? (
                <div className="card">
                  <div className="empty">
                    <strong>오늘은 예약이 없어요</strong>
                    가운데 버튼을 누르고 이렇게 말해 보세요.
                    <div>
                      <span className="example">“김민지 내일 세 시 속눈썹 연장”</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="list timeline">
                  {data.reservations.map((r, i) => {
                    const prev = data.reservations[i - 1];
                    const showNow = r.startAt && r.startAt > now.dateTime && (!prev || (prev.startAt ?? "") <= now.dateTime);
                    return (
                      <div key={r.id}>
                        {showNow && <div className="now-line">지금 {timeKo(now.dateTime)}</div>}
                        <Slot r={r} past={!!r.endAt && r.endAt <= now.dateTime} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <RecentCalls calls={data.missedCalls.filter((m) => m.status === "done")} />

            <div style={{ marginTop: 24, display: "flex", justifyContent: "center" }}>
              <button className="btn ghost" onClick={() => app.open((close) => <ManualMissedCall onClose={close} />)}>
                <Icon name="phoneMissed" /> 부재중 전화 직접 넣기
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}

function Slot({ r, past }: { r: Reservation; past: boolean }) {
  const app = useApp();
  const staff = r.staffId ? app.staffById.get(r.staffId) : undefined;
  const t = r.startAt ? timeParts(r.startAt) : null;
  return (
    <button className={`slot${past ? " past" : ""}${r.status === "cancelled" ? " cancelled" : ""}`} onClick={() => openReservation(app, r)}>
      <div className="t">
        {t && (
          <>
            <div className="ampm">{t.ampm}</div>
            <div className="start">{t.hm}</div>
            <div className="end">~{timeKo(r.endAt).replace(/^오[전후] /, "")}</div>
          </>
        )}
      </div>
      <div className="bar" style={{ background: staff?.color ?? "var(--accent)" }} />
      <div className="main">
        <div className="name">{r.customerName ?? "이름 없음"}</div>
        <div className="svc">
          {r.serviceName ?? "시술 미정"}
          {staff && app.serviceStaff.length > 1 ? ` · ${staff.name}` : ""}
        </div>
        {r.memo && <div className="memo">{r.memo}</div>}
        {(r.status !== "confirmed" || r.overlaps.length > 0) && (
          <div className="tags">
            {r.status !== "confirmed" && <span className={`badge ${STATUS_BADGE[r.status]}`}>{STATUS_LABEL[r.status]}</span>}
            {r.overlaps.length > 0 && r.status === "confirmed" && (
              <span className="badge danger">
                <Icon name="alert" size={12} /> 겹침
              </span>
            )}
          </div>
        )}
      </div>
    </button>
  );
}

function PendingItem({ r, app }: { r: Reservation; app: AppCtx }) {
  const isWeb = r.status === "requested";
  const start = r.startAt ? splitDateTime(r.startAt) : null;
  const date = start?.date ?? r.parse?.date ?? null;
  const time = start?.time ?? r.parse?.time ?? null;
  const icon: IconName = isWeb ? "globe" : r.source === "capture" ? "image" : r.source === "paste" ? "clipboard" : "mic";
  const missing = r.parse?.missing ?? [];
  return (
    <button className="task" onClick={() => openReservation(app, r)}>
      <span className={`ico${isWeb ? " web" : ""}`}>
        <Icon name={icon} />
      </span>
      <span className="main">
        <span className="kind" style={{ display: "block" }}>
          {isWeb ? "웹 예약 신청 · 확정해 주세요" : r.parse?.intent === "memo" ? "고객 메모 초안" : "예약 초안 · 확인해 주세요"}
          {r.createdByName && !isWeb ? ` · ${r.createdByName}` : ""}
        </span>
        <span className="what" style={{ display: "block" }}>
          {r.customerName ?? "이름 없음"}
          {date ? ` · ${dateKo(date, app.today).split(" · ")[0]}` : ""}
          {time ? ` ${timeKo(`${date ?? app.today}T${time}`)}` : ""}
          {r.serviceName ? ` · ${r.serviceName}` : ""}
        </span>
        {(missing.length > 0 || r.overlaps.length > 0 || (isWeb && r.memo)) && (
          <span className="detail" style={{ display: "block" }}>
            {missing.length > 0 && <span style={{ color: "var(--danger)" }}>빠진 것: {missing.map((f) => FIELD_KO[f]).join(", ")} </span>}
            {r.overlaps.length > 0 && <span style={{ color: "var(--danger)" }}>겹치는 예약 있음 </span>}
            {isWeb && r.memo && <span>“{r.memo}”</span>}
          </span>
        )}
      </span>
      <Icon name="right" className="chev" />
    </button>
  );
}

function MissedCallItem({ m }: { m: MissedCall }) {
  const app = useApp();
  const { busy, run } = useAction();
  const done = async () => {
    const ok = await run(() => api(`/missed-calls/${m.id}/status`, { body: { status: "done" } }));
    if (ok) app.refresh();
  };
  return (
    <div className="task">
      <span className="ico call">
        <Icon name="phoneMissed" />
      </span>
      <span className="main">
        <span className="kind" style={{ display: "block" }}>
          부재중 전화 · {agoKo(m.calledAt, app.today, app.boot.branch.timezone)}
        </span>
        <span className="what num" style={{ display: "block" }}>
          {m.customerName ? `${m.customerName} · ` : ""}
          {phoneKo(m.phone)}
        </span>
        <span className="detail" style={{ display: "block" }}>
          {m.smsResultLabel}
          {m.followUp === "booked" && (
            <>
              {" "}
              <span className="badge ok">웹 예약함</span>
            </>
          )}
          {m.followUp === "inquiry" && (
            <>
              {" "}
              <span className="badge accent">문의 남김</span>
            </>
          )}
        </span>
        <span className="actions">
          <a className="btn sm" href={`tel:${m.phone}`}>
            <Icon name="phone" /> 전화
          </a>
          <button
            className="btn sm"
            onClick={() =>
              app.open((close) => <BookingCard mode="new" prefill={{ phone: m.phone, name: m.customerName ?? "", customerId: m.customerId ?? undefined }} onClose={close} />)
            }
          >
            <Icon name="plus" /> 예약 넣기
          </button>
          <button className="btn sm ghost" onClick={done} disabled={busy}>
            <Icon name="check" /> 확인함
          </button>
        </span>
      </span>
    </div>
  );
}

function InquiryItem({ q }: { q: Inquiry }) {
  const app = useApp();
  const { busy, run } = useAction();
  const done = async () => {
    const ok = await run(() => api(`/inquiries/${q.id}/status`, { body: { status: "done" } }));
    if (ok) app.refresh();
  };
  return (
    <div className="task">
      <span className="ico ask">
        <Icon name="inbox" />
      </span>
      <span className="main">
        <span className="kind" style={{ display: "block" }}>
          웹 문의 · {agoKo(q.createdAt, app.today, app.boot.branch.timezone)}
        </span>
        <span className="what" style={{ display: "block" }}>
          {q.name} <span className="num" style={{ fontWeight: 500, color: "var(--text-2)" }}>{phoneKo(q.phone)}</span>
        </span>
        <span className="detail" style={{ display: "block", whiteSpace: "pre-wrap", color: "var(--text-2)" }}>
          {q.body}
        </span>
        <span className="actions">
          <a className="btn sm" href={`tel:${q.phone}`}>
            <Icon name="phone" /> 전화
          </a>
          <a className="btn sm" href={`sms:${q.phone}`}>
            <Icon name="message" /> 문자
          </a>
          <button className="btn sm ghost" onClick={done} disabled={busy}>
            <Icon name="check" /> 확인함
          </button>
        </span>
      </span>
    </div>
  );
}

function RecentCalls({ calls }: { calls: MissedCall[] }) {
  const app = useApp();
  if (!calls.length) return null;
  return (
    <div className="section">
      <div className="section-title">확인한 부재중 전화</div>
      <div className="list">
        {calls.slice(0, 5).map((m) => (
          <a key={m.id} className="row" href={`tel:${m.phone}`}>
            <div className="main">
              <div style={{ fontWeight: 600 }} className="num">
                {m.customerName ? `${m.customerName} · ` : ""}
                {phoneKo(m.phone)}
              </div>
              <div className="meta">
                {agoKo(m.calledAt, app.today, app.boot.branch.timezone)} · {m.smsResultLabel}
              </div>
            </div>
            <Icon name="phone" className="chev" />
          </a>
        ))}
      </div>
    </div>
  );
}

/** 착신전환을 아직 못 했거나 끊겼을 때: 부재중 번호를 직접 넣고 예약 링크 문자를 보낸다. */
function ManualMissedCall({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const { busy, run } = useAction();
  const [phone, setPhone] = useState("");
  const [send, setSend] = useState(true);
  const digits = normalizePhone(phone);
  const mobile = isMobile(digits);
  const submit = async () => {
    const res = await run(() => api<MissedCall>("/missed-calls", { body: { phone, send: send && mobile } }));
    if (!res) return;
    app.toast(res.smsResult === "sent" ? "예약 링크 문자를 보냈어요." : `기록했어요. (${res.smsResultLabel})`);
    app.refresh();
    onClose();
  };
  return (
    <Sheet
      title="부재중 전화 넣기"
      onClose={onClose}
      footer={
        <button className="btn big primary block" disabled={!digits || busy} onClick={submit}>
          {send && mobile ? "기록하고 문자 보내기" : "기록하기"}
        </button>
      }
    >
      <Field label="걸려 온 번호" hint="착신전환을 아직 연결하지 않았을 때 쓰세요. 같은 번호에는 하루 한 번만 보내요.">
        <input className="input num" inputMode="tel" autoFocus value={phone} placeholder="010-0000-0000" onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <label className="check">
        <input type="checkbox" checked={send && mobile} disabled={!mobile} onChange={(e) => setSend(e.target.checked)} />
        <span>
          예약 링크 문자 보내기
          <span className="sub">{mobile || !digits ? "부재중 문자 문구로 보내요." : "휴대폰 번호에만 보낼 수 있어요."}</span>
        </span>
      </label>
    </Sheet>
  );
}
