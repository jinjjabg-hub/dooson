// 고객: 이름·초성(ㄱㅁㅈ)·번호로 찾기, 고객 카드(지난 시술, 다음 예약, 메모).

import { useEffect, useState } from "react";
import type { CustomerCard as Card, CustomerListItem } from "../../../shared/types.ts";
import { STATUS_LABEL } from "../../../shared/types.ts";
import { formatShortDateKo, splitDateTime } from "../../../shared/time.ts";
import { api } from "../lib/api.ts";
import { agoKo, initial, phoneKo, timeKo } from "../lib/format.ts";
import { navigate } from "../lib/router.ts";
import { useAction, useApp, useData } from "../lib/store.tsx";
import { BookingCard } from "../components/BookingCard.tsx";
import { Icon } from "../components/Icon.tsx";
import { NoteComposer } from "../components/NoteComposer.tsx";
import { openReservation, STATUS_BADGE } from "../components/ReservationSheet.tsx";
import { ConfirmSheet, ErrorBox, Field, Loading, Notice, ScreenHead, Sheet, SwitchRow } from "../components/ui.tsx";

let rememberedQuery = "";

export function Customers() {
  const app = useApp();
  const [q, setQ] = useState(rememberedQuery);
  const [debounced, setDebounced] = useState(rememberedQuery);
  useEffect(() => {
    rememberedQuery = q;
    const t = setTimeout(() => setDebounced(q.trim()), 200);
    return () => clearTimeout(t);
  }, [q]);
  const { data, error, reload } = useData<CustomerListItem[]>(`/customers?q=${encodeURIComponent(debounced)}`);

  return (
    <>
      <ScreenHead
        title="고객"
        actions={
          <button className="btn sm" onClick={() => app.open((close) => <NewCustomer onClose={close} />)}>
            <Icon name="plus" /> 고객
          </button>
        }
      />
      <div className="screen-body">
        <div className="search">
          <Icon name="search" />
          <input
            className="input"
            type="search"
            value={q}
            placeholder="이름, 초성(ㄱㅁㅈ), 번호 뒤 4자리"
            enterKeyHint="search"
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="section">
          {error && !data ? (
            <ErrorBox text={error} onRetry={reload} />
          ) : !data ? (
            <Loading />
          ) : data.length === 0 ? (
            <div className="card">
              <div className="empty">
                {debounced ? (
                  <>
                    <strong>‘{debounced}’ 고객이 없어요</strong>
                    이름의 첫 글자만 넣거나 번호 뒤 4자리로 찾아 보세요.
                  </>
                ) : (
                  <>
                    <strong>아직 고객이 없어요</strong>
                    예약을 확정하면 고객 카드가 저절로 생겨요. 쓰던 명단이 있으면 설정 › 고객 명단 가져오기에서 한 번에 넣을 수 있어요.
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="list">
              {data.map((c) => (
                <button key={c.id} className="row" onClick={() => navigate(`/customers/${c.id}`)}>
                  <span className="avatar">{initial(c.name)}</span>
                  <span className="main">
                    <span className="title" style={{ display: "block" }}>
                      {c.name}
                    </span>
                    <span className="meta num" style={{ display: "block" }}>
                      {c.phone ? phoneKo(c.phone) : "번호 없음"}
                      {c.visitCount ? ` · 방문 ${c.visitCount}회` : ""}
                    </span>
                  </span>
                  <span className="trail" style={{ textAlign: "right" }}>
                    {c.nextVisit ? (
                      <span className="badge accent">다음 {formatShortDateKo(c.nextVisit.slice(0, 10))}</span>
                    ) : c.lastVisit ? (
                      `지난 ${formatShortDateKo(c.lastVisit.slice(0, 10))}`
                    ) : (
                      ""
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
          {data && data.length >= 100 && <div className="hint" style={{ textAlign: "center", marginTop: 8 }}>100명까지 보여요. 이름으로 찾아 주세요.</div>}
        </div>
      </div>
    </>
  );
}

function NewCustomer({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const { busy, run } = useAction();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const submit = async () => {
    const res = await run(() => api<{ id: number }>("/customers", { body: { name, phone: phone || null } }));
    if (!res) return;
    app.toast("고객을 만들었어요.");
    app.go(`/customers/${res.id}`);
  };
  return (
    <Sheet
      title="고객 추가"
      onClose={onClose}
      footer={
        <button className="btn big primary block" disabled={!name.trim() || busy} onClick={submit}>
          만들기
        </button>
      }
    >
      <Field label="이름">
        <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="전화번호" hint="같은 번호의 고객은 한 명만 둘 수 있어요.">
        <input className="input num" inputMode="tel" value={phone} placeholder="010-0000-0000" onChange={(e) => setPhone(e.target.value)} />
      </Field>
    </Sheet>
  );
}

export function CustomerDetail({ id }: { id: number }) {
  const app = useApp();
  const { today, isOwner, boot } = app;
  const { data: c, error, reload } = useData<Card>(`/customers/${id}`);
  const { run } = useAction();

  const back = () => (history.length > 1 ? history.back() : navigate("/customers"));

  if (!c) {
    return (
      <>
        <ScreenHead title="고객" back={back} />
        <div className="screen-body">{error ? <ErrorBox text={error} onRetry={reload} /> : <Loading />}</div>
      </>
    );
  }

  const deleteNote = async (noteId: number) => {
    const ok = await run(() => api(`/notes/${noteId}`, { method: "DELETE" }));
    if (ok) app.refresh();
  };

  return (
    <>
      <ScreenHead
        title=""
        back={back}
        actions={
          <button className="btn sm" onClick={() => app.open((close) => <EditCustomer c={c} onClose={close} />)}>
            <Icon name="pencil" /> 고치기
          </button>
        }
      />
      <div className="screen-body">
        <div className="profile">
          <div className="name">{c.name}</div>
          <div className="phone">{c.phone ? phoneKo(c.phone) : "번호 없음"}</div>
          <div className="stats">
            <span className="badge">{c.stats.visits ? `방문 ${c.stats.visits}회` : "첫 방문 전"}</span>
            {c.stats.noShows > 0 && <span className="badge danger">노쇼 {c.stats.noShows}</span>}
            {c.stats.cancels > 0 && <span className="badge">취소 {c.stats.cancels}</span>}
            {c.smsOptOut && <span className="badge warn">문자 거부</span>}
            {!c.smsOptOut && c.adConsent && <span className="badge">광고 동의</span>}
          </div>
        </div>

        <div className="contact-row">
          {c.phone ? (
            <>
              <a className="btn" href={`tel:${c.phone}`}>
                <Icon name="phone" />
                전화
              </a>
              <a className="btn" href={`sms:${c.phone}`}>
                <Icon name="message" />
                문자
              </a>
            </>
          ) : (
            <>
              <span />
              <span />
            </>
          )}
          <button className="btn" onClick={() => app.open((close) => <BookingCard mode="new" prefill={{ customerId: c.id, name: c.name, phone: c.phone ?? "" }} onClose={close} />)}>
            <Icon name="plus" />
            예약 넣기
          </button>
        </div>

        {c.retouchDue && (
          <div className="section">
            <Notice kind="accent" icon="clock">
              리터치 시기예요: <strong>{formatShortDateKo(c.retouchDue.date)}</strong> 쯤 ({c.retouchDue.serviceName})
            </Notice>
          </div>
        )}

        <div className="section">
          <div className="section-title">다음 예약</div>
          {c.upcoming.length ? (
            <div className="list">
              {c.upcoming.map((r) => (
                <button key={r.id} className="row" onClick={() => openReservation(app, r)}>
                  <div className="main">
                    <div className="title">
                      {r.startAt ? `${formatShortDateKo(splitDateTime(r.startAt).date)} ${timeKo(r.startAt)}` : "시간 미정"}
                    </div>
                    <div className="meta">{r.serviceName ?? "시술 미정"}</div>
                  </div>
                  {r.status !== "confirmed" && <span className={`badge ${STATUS_BADGE[r.status]}`}>{STATUS_LABEL[r.status]}</span>}
                  <Icon name="right" className="chev" />
                </button>
              ))}
            </div>
          ) : (
            <div className="card">
              <div className="empty" style={{ padding: 16 }}>
                잡힌 예약이 없어요.
              </div>
            </div>
          )}
        </div>

        <div className="section">
          <div className="section-title">
            메모 <span className="count">{c.notes.length || ""}</span>
          </div>
          <div className="list">
            <NoteComposer customerId={c.id} />
            {c.notes.map((n) => (
              <div key={n.id} className="note">
                <div className="body">{n.body}</div>
                <div className="meta">
                  {n.input === "voice" && <Icon name="mic" />}
                  {agoKo(n.createdAt, today, boot.branch.timezone)}
                  {n.createdByName ? ` · ${n.createdByName}` : ""}
                  <span style={{ flex: 1 }} />
                  <button
                    className="link-btn"
                    style={{ color: "var(--text-3)", fontWeight: 500 }}
                    onClick={() =>
                      app.open((close) => (
                        <ConfirmSheet
                          title="메모를 지울까요?"
                          body={n.body}
                          confirmLabel="지우기"
                          danger
                          onClose={close}
                          onConfirm={async () => {
                            close();
                            await deleteNote(n.id);
                          }}
                        />
                      ))
                    }
                  >
                    지우기
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="section">
          <div className="section-title">
            지난 시술 <span className="count">{c.history.length || ""}</span>
          </div>
          {c.history.length ? (
            <div className="list">
              {c.history.map((r) => (
                <button key={r.id} className="row" onClick={() => openReservation(app, r)}>
                  <div className="main">
                    <div style={{ fontWeight: 600 }}>{r.serviceName ?? "시술"}</div>
                    <div className="meta num">
                      {r.startAt ? formatShortDateKo(r.startAt.slice(0, 10)) : ""}
                      {r.memo ? ` · ${r.memo}` : ""}
                    </div>
                  </div>
                  <span className={`badge ${STATUS_BADGE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="card">
              <div className="empty" style={{ padding: 16 }}>
                아직 다녀간 기록이 없어요.
              </div>
            </div>
          )}
        </div>

        {isOwner && (
          <div style={{ marginTop: 32, display: "flex", justifyContent: "center" }}>
            <button className="btn ghost danger" onClick={() => app.open((close) => <DeleteCustomer c={c} onClose={close} />)}>
              <Icon name="trash" /> 고객 지우기
            </button>
          </div>
        )}
      </div>
    </>
  );
}

function EditCustomer({ c, onClose }: { c: Card; onClose: () => void }) {
  const app = useApp();
  const { busy, run } = useAction();
  const [name, setName] = useState(c.name);
  const [phone, setPhone] = useState(c.phone ? phoneKo(c.phone) : "");
  const [optOut, setOptOut] = useState(c.smsOptOut);
  const [ad, setAd] = useState(c.adConsent);
  const save = async () => {
    const ok = await run(() => api(`/customers/${c.id}`, { method: "PATCH", body: { name, phone: phone || null, smsOptOut: optOut, adConsent: ad } }));
    if (!ok) return;
    app.toast("고객 정보를 고쳤어요.");
    app.refresh();
    onClose();
  };
  return (
    <Sheet
      title="고객 정보"
      onClose={onClose}
      footer={
        <button className="btn big primary block" disabled={busy || !name.trim()} onClick={save}>
          저장
        </button>
      }
    >
      <Field label="이름">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="전화번호">
        <input className="input num" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <div className="list">
        <SwitchRow title="문자 받지 않음" sub="어떤 문자도 보내지 않아요." checked={optOut} onChange={setOptOut} />
        <SwitchRow
          title="광고 문자 받기"
          sub={
            c.adConsent && c.adConsentAt
              ? `${c.adConsentAt.slice(0, 10).replaceAll("-", ".")}에 동의했어요. 재방문 안내 문자가 가요.`
              : "손님이 동의했을 때만 켜 주세요. 켜면 재방문 안내 문자가 가요."
          }
          checked={ad}
          onChange={setAd}
        />
      </div>
    </Sheet>
  );
}

function DeleteCustomer({ c, onClose }: { c: Card; onClose: () => void }) {
  const app = useApp();
  const { run } = useAction();
  return (
    <ConfirmSheet
      title={`${c.name} 님을 지울까요?`}
      body="고객 카드와 메모가 지워지고, 지난 예약에 남은 이름과 번호도 지워져요. 되돌릴 수 없어요. 손님이 개인정보 삭제를 요청했을 때 쓰세요."
      confirmLabel="지우기"
      danger
      onClose={onClose}
      onConfirm={async () => {
        const ok = await run(() => api(`/customers/${c.id}`, { method: "DELETE" }));
        if (!ok) return;
        app.toast("고객을 지웠어요.");
        app.go("/customers");
      }}
    />
  );
}
