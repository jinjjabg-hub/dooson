// 예약 한 건 보기: 시간·고객·시술 + 그 고객의 메모와 지난 방문(원칙: 예약에서 한 번 누르면 고객 카드).

import type { CustomerCard, Reservation } from "../../../shared/types.ts";
import { CHANNEL_LABEL, SOURCE_LABEL, STATUS_LABEL } from "../../../shared/types.ts";
import { formatShortDateKo, minutesBetween, splitDateTime } from "../../../shared/time.ts";
import { api } from "../lib/api.ts";
import { dateKo, durationKo, phoneKo, timeKo } from "../lib/format.ts";
import { useAction, useApp, useData, type AppCtx } from "../lib/store.tsx";
import { BookingCard } from "./BookingCard.tsx";
import { Icon } from "./Icon.tsx";
import { NoteComposer } from "./NoteComposer.tsx";
import { ConfirmSheet, ErrorBox, Loading, Notice, Sheet } from "./ui.tsx";

/** 예약을 연다. 확인이 필요한 예약(초안·웹 신청)은 바로 확인 카드로. */
export function openReservation(app: AppCtx, r: Reservation | number): void {
  if (typeof r !== "number" && (r.status === "draft" || r.status === "requested")) {
    app.open((close) => <BookingCard mode="confirm" reservation={r} onClose={close} />);
    return;
  }
  const id = typeof r === "number" ? r : r.id;
  app.open((close) => <ReservationSheet id={id} initial={typeof r === "number" ? undefined : r} onClose={close} />);
}

export const STATUS_BADGE: Record<Reservation["status"], string> = {
  draft: "warn",
  requested: "warn",
  confirmed: "",
  completed: "ok",
  cancelled: "",
  no_show: "danger",
};

function ReservationSheet({ id, initial, onClose }: { id: number; initial?: Reservation; onClose: () => void }) {
  const app = useApp();
  const { today, staffById, serviceStaff, open, toast, refresh } = app;
  const { data, error, reload } = useData<Reservation>(`/reservations/${id}`);
  const r = data ?? initial;
  const card = useData<CustomerCard>(r?.customerId ? `/customers/${r.customerId}` : null);
  const { busy, run } = useAction();

  if (r && (r.status === "draft" || r.status === "requested")) return <BookingCard mode="confirm" reservation={r} onClose={onClose} />;
  if (!r) {
    return (
      <Sheet title="예약" onClose={onClose}>
        {error ? <ErrorBox text={error} onRetry={reload} /> : <Loading />}
      </Sheet>
    );
  }

  const start = r.startAt ? splitDateTime(r.startAt) : null;
  const minutes = r.startAt && r.endAt ? minutesBetween(r.startAt, r.endAt) : null;
  const staff = r.staffId ? staffById.get(r.staffId) : undefined;
  const c = card.data;

  async function setStatus(status: Reservation["status"], done: string) {
    const ok = await run(() => api(`/reservations/${r!.id}/status`, { body: { status } }));
    if (!ok) return;
    toast(done);
    refresh();
  }

  function askCancel() {
    open((close) => (
      <ConfirmSheet
        title="예약을 취소할까요?"
        body="예약표에서 빠지고 전날 안내 문자도 가지 않아요. 기록은 고객 카드에 남아요."
        confirmLabel="예약 취소"
        danger
        onClose={close}
        onConfirm={async () => {
          close();
          await setStatus("cancelled", "예약을 취소했어요.");
        }}
      />
    ));
  }

  const footer =
    r.status === "confirmed" ? (
      <div className="btn-row">
        <button className="btn big danger" onClick={askCancel} disabled={busy}>
          취소
        </button>
        <button className="btn big" onClick={() => setStatus("no_show", "노쇼로 표시했어요.")} disabled={busy}>
          노쇼
        </button>
        <button className="btn big primary" onClick={() => open((close) => <BookingCard mode="edit" reservation={r} onClose={close} />)} disabled={busy}>
          <Icon name="pencil" /> 고치기
        </button>
      </div>
    ) : r.status === "cancelled" ? (
      <button className="btn big block" onClick={() => setStatus("confirmed", "예약을 되살렸어요.")} disabled={busy}>
        <Icon name="refresh" /> 예약 되살리기
      </button>
    ) : r.status === "no_show" ? (
      <button className="btn big block" onClick={() => setStatus("completed", "완료로 바꿨어요.")} disabled={busy}>
        완료로 바꾸기
      </button>
    ) : r.status === "completed" ? (
      <button className="btn big block" onClick={() => setStatus("no_show", "노쇼로 바꿨어요.")} disabled={busy}>
        노쇼로 바꾸기
      </button>
    ) : null;

  return (
    <Sheet
      title={
        <>
          예약 <span className={`badge ${STATUS_BADGE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
        </>
      }
      label="예약"
      onClose={onClose}
      tall
      footer={footer}
    >
      {start && (
        <div style={{ marginBottom: 16 }}>
          <div className="num" style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1.2 }}>
            {timeKo(r.startAt)} – {timeKo(r.endAt)}
          </div>
          <div style={{ color: "var(--text-2)", marginTop: 4 }}>
            {dateKo(start.date, today)}
            {minutes ? ` · ${durationKo(minutes)}` : ""}
          </div>
        </div>
      )}

      {r.overlaps.length > 0 && r.status === "confirmed" && (
        <div style={{ marginBottom: 16 }}>
          <Notice kind="danger" icon="alert">
            <strong>겹치는 일정이 있어요.</strong>
            <ul>
              {r.overlaps.map((o) => (
                <li key={`${o.kind}${o.id}`}>
                  {timeKo(o.startAt)}–{timeKo(o.endAt)} {o.label}
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}

      <div className="list">
        <div className="row">
          <div className="main">
            <div className="title" style={{ fontSize: 20 }}>
              {r.customerName ?? "이름 없음"}
            </div>
            <div className="meta num">{r.customerPhone ? phoneKo(r.customerPhone) : "번호 없음"}</div>
          </div>
        </div>
        <div className="row">
          <div className="main">
            <div className="meta">시술</div>
            <div style={{ fontWeight: 600 }}>{r.serviceName ?? "시술 미정"}</div>
          </div>
          {serviceStaff.length > 1 && (
            <div style={{ textAlign: "right" }}>
              <div className="meta">담당</div>
              <div style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                {staff && <span style={{ width: 10, height: 10, borderRadius: 5, background: staff.color }} />}
                {staff?.name ?? "누구나"}
              </div>
            </div>
          )}
        </div>
        {r.memo && (
          <div className="row">
            <div className="main">
              <div className="meta">메모</div>
              <div style={{ whiteSpace: "pre-wrap" }}>{r.memo}</div>
            </div>
          </div>
        )}
        <div className="row">
          <div className="main meta">
            {SOURCE_LABEL[r.source]}
            {r.channel ? ` · ${CHANNEL_LABEL[r.channel]}` : ""}
            {r.createdByName ? ` · ${r.createdByName} 님이 넣음` : ""}
            {r.reminderStatus === "sent" ? " · 전날 안내 보냄" : r.reminderStatus === "failed" ? " · 전날 안내 실패" : ""}
          </div>
        </div>
      </div>

      {r.customerPhone && (
        <div className="contact-row">
          <a className="btn" href={`tel:${r.customerPhone}`}>
            <Icon name="phone" />
            전화
          </a>
          <a className="btn" href={`sms:${r.customerPhone}`}>
            <Icon name="message" />
            문자
          </a>
          {r.customerId ? (
            <button className="btn" onClick={() => app.go(`/customers/${r.customerId}`)}>
              <Icon name="user" />
              고객 카드
            </button>
          ) : (
            <span />
          )}
        </div>
      )}

      {r.customerId && (
        <div className="section">
          <div className="section-title">
            고객 메모
            {!r.customerPhone && (
              <button className="link-btn end" onClick={() => app.go(`/customers/${r.customerId}`)}>
                고객 카드 전체 보기
              </button>
            )}
          </div>
          <div className="list">
            <NoteComposer customerId={r.customerId} />
            {card.loading && !c ? (
              <Loading />
            ) : c && c.notes.length ? (
              c.notes.slice(0, 3).map((n) => (
                <div key={n.id} className="note">
                  <div className="body">{n.body}</div>
                  <div className="meta">
                    {n.input === "voice" && <Icon name="mic" />}
                    {formatShortDateKo(n.createdAt.slice(0, 10))}
                    {n.createdByName ? ` · ${n.createdByName}` : ""}
                  </div>
                </div>
              ))
            ) : (
              <div className="empty" style={{ padding: 16 }}>
                아직 메모가 없어요.
              </div>
            )}
          </div>
          {c?.retouchDue && (
            <div style={{ marginTop: 12 }}>
              <Notice kind="accent" icon="clock">
                리터치 시기: {formatShortDateKo(c.retouchDue.date)} ({c.retouchDue.serviceName})
              </Notice>
            </div>
          )}
          {c && c.history.length > 0 && (
            <>
              <div className="section-title" style={{ marginTop: 20 }}>
                지난 방문 <span className="count">{c.stats.visits}회</span>
              </div>
              <div className="list">
                {c.history
                  .filter((h) => h.id !== r.id)
                  .slice(0, 3)
                  .map((h) => (
                    <div key={h.id} className="row">
                      <div className="main">
                        <div style={{ fontWeight: 600 }}>{h.serviceName ?? "시술"}</div>
                        <div className="meta">{h.startAt ? formatShortDateKo(h.startAt.slice(0, 10)) : ""}</div>
                      </div>
                      <span className={`badge ${STATUS_BADGE[h.status]}`}>{STATUS_LABEL[h.status]}</span>
                    </div>
                  ))}
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
