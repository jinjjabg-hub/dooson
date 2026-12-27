// 확인 카드: 말·캡처·붙여넣기·웹 예약으로 들어온 초안을 확인해서 확정한다.
// 직접 예약 넣기와 확정된 예약 고치기도 같은 카드를 쓴다.
// 원칙 3: AI나 규칙이 채운 칸은 원장·직원이 보고 '확정'을 눌러야 예약이 된다.

import { useEffect, useMemo, useState } from "react";
import type { Channel, CustomerCandidate, OverlapInfo, ParseField, Reservation } from "../../../shared/types.ts";
import { isMobile, normalizePhone } from "../../../shared/phone.ts";
import { renderTemplate, smsCostWon, smsTypeOf } from "../../../shared/sms.ts";
import { addDays, addMinutes, formatShortDateKo, formatTimeKo, formatTimeKoSpoken, isValidDate, isValidTime, minutesBetween, splitDateTime } from "../../../shared/time.ts";
import { api } from "../lib/api.ts";
import { dateKo, durationKo, phoneKo, timeKo } from "../lib/format.ts";
import { useAction, useApp } from "../lib/store.tsx";
import { Icon } from "./Icon.tsx";
import { ConfirmSheet, Field, Group, Notice, Seg, Sheet } from "./ui.tsx";

export interface BookingPrefill {
  date?: string;
  time?: string;
  customerId?: number;
  name?: string;
  phone?: string;
  staffId?: number | null;
}

type Mode = "confirm" | "new" | "edit";

interface Form {
  intent: "booking" | "memo";
  customerId: number | "new" | null;
  name: string;
  phone: string;
  date: string;
  time: string;
  menuItemId: number | null;
  customService: boolean;
  serviceName: string;
  durationMin: number;
  staffId: number | null;
  channel: Channel | null;
  memo: string;
  sendSms: boolean;
  noteBody: string;
}

const DURATIONS = [10, 15, 20, 30, 40, 45, 50, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, 420, 480];

const CHANNELS: { value: Channel; label: string }[] = [
  { value: "phone", label: "전화" },
  { value: "naver", label: "네이버" },
  { value: "kakao", label: "카톡" },
  { value: "visit", label: "방문" },
  { value: "other", label: "기타" },
];

const SOURCE_SAID: Record<string, string> = {
  voice: "들은 말",
  paste: "붙여 넣은 글",
  capture: "캡처에서 읽었어요",
  web: "웹 예약 신청",
  manual: "직접 넣음",
};

export function BookingCard({
  mode,
  reservation: r,
  prefill,
  onClose,
  onDone,
  notice,
}: {
  mode: Mode;
  reservation?: Reservation;
  prefill?: BookingPrefill;
  onClose: () => void;
  onDone?: (r: Reservation | null) => void;
  /** 카드 맨 위에 보일 안내(예: 바로 넣지 못한 까닭) */
  notice?: string;
}) {
  const app = useApp();
  const { boot, today, isOwner, serviceStaff, activeMenu, menuById, toast, refresh, open } = app;
  const { busy, run } = useAction();
  const meta = r?.parse ?? null;
  const isRequest = r?.status === "requested";
  const isDraft = r?.status === "draft";

  const [f, setF] = useState<Form>(() => {
    const start = r?.startAt ? splitDateTime(r.startAt) : null;
    const menuItem = r?.menuItemId ? menuById.get(r.menuItemId) : undefined;
    const serviceText = !r?.menuItemId ? (r?.serviceName ?? meta?.serviceText ?? "") : "";
    const duration = r?.startAt && r?.endAt ? minutesBetween(r.startAt, r.endAt) : (menuItem?.durationMin ?? 60);
    const phone = r?.customerPhone ?? prefill?.phone ?? "";
    return {
      intent: meta?.intent ?? "booking",
      customerId: r?.customerId ?? prefill?.customerId ?? null,
      name: r?.customerName ?? prefill?.name ?? "",
      phone: phone ? phoneKo(phone) : "",
      date: start?.date ?? meta?.date ?? prefill?.date ?? (mode === "new" ? today : ""),
      time: start?.time ?? meta?.time ?? prefill?.time ?? "",
      menuItemId: r?.menuItemId ?? null,
      customService: !!serviceText,
      serviceName: serviceText,
      durationMin: duration,
      staffId: r?.staffId ?? prefill?.staffId ?? null,
      channel: r?.channel ?? (mode === "new" ? "phone" : null),
      memo: r?.memo ?? "",
      sendSms: isRequest ? boot.branch.confirmSmsDefault : false,
      noteBody: r?.rawText ?? r?.memo ?? "",
    };
  });
  const [touched, setTouched] = useState<Set<ParseField>>(() => new Set());
  const [errors, setErrors] = useState<Partial<Record<ParseField, string>>>({});
  const [cands, setCands] = useState<CustomerCandidate[]>(meta?.customerCandidates ?? []);
  const [overlaps, setOverlaps] = useState<OverlapInfo[]>(r?.overlaps ?? []);

  const set = <K extends keyof Form>(key: K, value: Form[K], field?: ParseField) => {
    setF((prev) => ({ ...prev, [key]: value }));
    if (field) {
      setTouched((t) => new Set(t).add(field));
      setErrors((e) => ({ ...e, [field]: undefined }));
    }
  };

  const stateOf = (field: ParseField): "missing" | "unsure" | null => {
    if (touched.has(field) || !meta) return null;
    if (meta.missing.includes(field)) return "missing";
    if (meta.unsure.includes(field)) return "unsure";
    return null;
  };

  // 이름·번호를 고치면 같은 고객이 있는지 다시 찾는다.
  useEffect(() => {
    if (mode === "edit") return;
    const name = f.name.trim();
    const digits = f.phone.replace(/\D/g, "");
    if (!name && digits.length < 4) {
      setCands([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      const q = new URLSearchParams();
      if (name) q.set("name", name);
      if (digits.length >= 4) q.set("phone", digits);
      api<CustomerCandidate[]>(`/customers/candidates?${q}`, { signal: ctrl.signal }).then(setCands, () => {});
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [f.name, f.phone, mode]);

  // 날짜·시간·담당을 바꾸면 겹치는 예약을 다시 본다.
  useEffect(() => {
    if (f.intent === "memo" || !isValidDate(f.date) || !isValidTime(f.time)) {
      setOverlaps([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      const q = new URLSearchParams({ date: f.date, time: f.time, durationMin: String(f.durationMin) });
      if (f.staffId) q.set("staffId", String(f.staffId));
      if (r) q.set("excludeId", String(r.id));
      api<OverlapInfo[]>(`/overlaps?${q}`, { signal: ctrl.signal }).then(setOverlaps, () => {});
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [f.date, f.time, f.durationMin, f.staffId, f.intent, r]);

  const selectedCand = typeof f.customerId === "number" ? cands.find((c) => c.id === f.customerId) : undefined;
  const phoneDigits = normalizePhone(f.phone);
  const effectivePhone = phoneDigits ?? selectedCand?.phone ?? null;
  const smsPossible = isMobile(effectivePhone);
  const serviceLabel = f.customService ? f.serviceName.trim() : f.menuItemId ? (menuById.get(f.menuItemId)?.name ?? "") : "";

  const smsPreview = useMemo(() => {
    if (!boot.settings || !isValidDate(f.date) || !isValidTime(f.time)) return null;
    const text = renderTemplate(boot.settings.confirmTemplate, {
      샵이름: boot.branch.name,
      예약링크: boot.settings.bookingUrl,
      매장번호: phoneKo(boot.settings.phone),
      고객이름: f.name.trim(),
      날짜: formatShortDateKo(f.date),
      시간: formatTimeKoSpoken(f.time),
      시술: serviceLabel || "시술",
    });
    return { text, type: smsTypeOf(text), cost: smsCostWon(text) };
  }, [boot, f.date, f.time, f.name, serviceLabel]);

  function pickCandidate(c: CustomerCandidate | "new") {
    if (c === "new") {
      setF((p) => ({ ...p, customerId: "new" }));
      return;
    }
    setF((p) => ({ ...p, customerId: c.id, name: c.name, phone: c.phone ? phoneKo(c.phone) : p.phone }));
    setTouched((t) => new Set(t).add("name"));
    setErrors((e) => ({ ...e, name: undefined }));
  }

  function pickMenu(id: number) {
    const item = menuById.get(id);
    setF((p) => ({ ...p, menuItemId: id, customService: false, durationMin: item?.durationMin ?? p.durationMin }));
    setTouched((t) => new Set(t).add("service"));
    setErrors((e) => ({ ...e, service: undefined }));
  }

  function validate(): boolean {
    const e: Partial<Record<ParseField, string>> = {};
    if (mode !== "edit" && !f.name.trim()) e.name = "고객 이름을 적어 주세요.";
    if (!isValidDate(f.date)) e.date = "날짜를 골라 주세요.";
    if (!isValidTime(f.time)) e.time = "시간을 골라 주세요.";
    if (f.customService ? !f.serviceName.trim() : !f.menuItemId) e.service = "시술을 골라 주세요.";
    setErrors(e);
    if (Object.keys(e).length) {
      toast("빠진 칸을 채워 주세요.", "error");
      return false;
    }
    return true;
  }

  async function submit() {
    if (f.intent === "memo") return saveMemo();
    if (!validate()) return;
    const common = {
      date: f.date,
      time: f.time,
      durationMin: f.durationMin,
      menuItemId: f.customService ? null : f.menuItemId,
      serviceName: f.customService ? f.serviceName.trim() : null,
      staffId: f.staffId,
      memo: f.memo,
    };
    if (mode === "edit" && r) {
      const updated = await run(() => api<Reservation>(`/reservations/${r.id}`, { method: "PATCH", body: common }));
      if (!updated) return;
      toast("예약을 고쳤어요.");
      refresh();
      onDone?.(updated);
      onClose();
      return;
    }
    const body = {
      ...common,
      customerId: f.customerId,
      name: f.name.trim(),
      phone: f.phone.trim() || null,
      channel: f.channel,
      sendSms: smsPossible && f.sendSms,
    };
    const res = await run(() =>
      api<{ reservation: Reservation; sms: { ok: true; test?: true } | { ok: false; error: string } | null }>(
        mode === "new" ? "/reservations" : `/reservations/${r!.id}/confirm`,
        { body },
      ),
    );
    if (!res) return;
    const booked = mode === "new" ? "예약을 넣었어요." : "예약을 확정했어요.";
    toast(res.sms?.ok ? (res.sms.test ? `${booked} 문자는 시험 상태라 안 나갔어요.` : "예약을 확정하고 문자를 보냈어요.") : booked);
    if (res.sms && !res.sms.ok) toast(`문자는 못 보냈어요: ${res.sms.error}`, "error");
    refresh();
    onDone?.(res.reservation);
    onClose();
  }

  async function saveMemo() {
    if (!r) return;
    const body = f.noteBody.trim();
    if (!body) {
      toast("메모 내용을 적어 주세요.", "error");
      return;
    }
    let customerId = f.customerId;
    if (customerId === null) {
      if (!f.name.trim()) {
        setErrors({ name: "누구의 메모인지 이름을 적거나 골라 주세요." });
        return;
      }
      customerId = "new";
    }
    const res = await run(() =>
      api<{ customerId: number }>(`/reservations/${r.id}/note`, { body: { customerId, name: f.name.trim(), phone: f.phone.trim() || null, body } }),
    );
    if (!res) return;
    toast("고객 카드에 메모를 남겼어요.");
    refresh();
    onDone?.(null);
    app.go(`/customers/${res.customerId}`);
  }

  function discard() {
    if (!r) return;
    open((close) => (
      <ConfirmSheet
        title={isRequest ? "이 신청을 거절할까요?" : "이 초안을 지울까요?"}
        body={isRequest ? "예약표에서 빠지고, 손님 확인 화면에는 '예약되지 않았어요'로 보여요." : "들은 내용은 남지 않아요."}
        confirmLabel={isRequest ? "거절하기" : "지우기"}
        danger
        onClose={close}
        onConfirm={async () => {
          const ok = await run(async () => {
            if (isRequest) await api(`/reservations/${r.id}/status`, { body: { status: "cancelled" } });
            else await api(`/reservations/${r.id}`, { method: "DELETE" });
            return true;
          });
          if (!ok) {
            close();
            return;
          }
          toast(isRequest ? "신청을 거절했어요." : "초안을 지웠어요.");
          refresh();
          onDone?.(null);
          app.closeAll();
        }}
      />
    ));
  }

  const title = mode === "edit" ? "예약 고치기" : mode === "new" ? "예약 넣기" : isRequest ? "웹 예약 신청 확인" : f.intent === "memo" ? "고객 메모 확인" : "예약 확인";
  const endTime = isValidDate(f.date) && isValidTime(f.time) ? splitDateTime(addMinutes(`${f.date}T${f.time}`, f.durationMin)).time : null;
  const durationOptions = DURATIONS.includes(f.durationMin) ? DURATIONS : [...DURATIONS, f.durationMin].sort((a, b) => a - b);

  const primaryLabel =
    f.intent === "memo" ? "고객 메모로 저장" : mode === "edit" ? "저장" : mode === "new" ? "예약 넣기" : "확정하기";

  return (
    <Sheet
      title={title}
      onClose={onClose}
      tall
      footer={
        <div className="btn-row">
          {(isDraft || isRequest) && (
            <button className="btn big danger" style={{ flex: "0 0 auto" }} onClick={discard} disabled={busy}>
              {isRequest ? "거절" : <Icon name="trash" />}
              {isDraft && <span className="sr-only">초안 지우기</span>}
            </button>
          )}
          <button className="btn big primary" onClick={submit} disabled={busy}>
            <Icon name="check" />
            {busy ? "저장하는 중…" : primaryLabel}
          </button>
        </div>
      }
    >
      {notice && (
        <div style={{ marginBottom: 12 }}>
          <Notice kind="warn" icon="alert">
            {notice}
          </Notice>
        </div>
      )}
      {r && mode === "confirm" && (
        <div className="said">
          <div className="who">
            <Icon name={r.source === "voice" ? "mic" : r.source === "capture" ? "image" : r.source === "web" ? "globe" : "clipboard"} />
            {SOURCE_SAID[r.source] ?? "들어온 내용"}
            {meta && meta.engine !== "rules" && <span className="badge accent">AI가 읽음</span>}
          </div>
          {r.rawText ? <div>“{r.rawText}”</div> : r.source === "web" ? <div>{r.memo ? `손님 메모: ${r.memo}` : "손님이 예약 페이지에서 신청했어요."}</div> : null}
          {meta?.note && <div style={{ marginTop: 4, fontSize: 14 }}>{meta.note}</div>}
        </div>
      )}

      {isDraft && meta && (
        <div style={{ marginBottom: 16 }}>
          <Seg
            value={f.intent}
            onChange={(v) => set("intent", v)}
            options={[
              { value: "booking", label: "예약" },
              { value: "memo", label: "고객 메모" },
            ]}
          />
        </div>
      )}

      {/* 고객 */}
      {mode === "edit" ? (
        <Group label="고객">
          <div style={{ fontSize: 18, fontWeight: 700 }}>{r?.customerName ?? "이름 없음"}</div>
          {r?.customerPhone && <div className="muted num">{phoneKo(r.customerPhone)}</div>}
        </Group>
      ) : (
        <>
          <div className="input-row">
            <Field label="고객 이름" state={stateOf("name")} error={errors.name}>
              <input
                className="input"
                value={f.name}
                autoComplete="off"
                enterKeyHint="next"
                placeholder="김민지"
                onChange={(e) => {
                  set("name", e.target.value, "name");
                  if (typeof f.customerId === "number") set("customerId", null);
                }}
              />
            </Field>
            <Field label="전화번호">
              <input
                className="input num"
                value={f.phone}
                inputMode="tel"
                autoComplete="off"
                placeholder="010-0000-0000"
                onChange={(e) => {
                  set("phone", e.target.value);
                  if (typeof f.customerId === "number") set("customerId", null);
                }}
              />
            </Field>
          </div>
          {cands.length > 0 && (
            <div className="field" style={{ marginTop: -8 }}>
              <div className="hint" style={{ marginTop: 0 }}>
                {selectedCand ? "이 고객으로 저장해요." : "이미 있는 고객이면 골라 주세요."}
              </div>
              {cands.map((c) => (
                <button key={c.id} type="button" className="cand" aria-pressed={f.customerId === c.id} onClick={() => pickCandidate(c)}>
                  <span className="radio-dot" />
                  <span className="main">
                    <span className="name">{c.name}</span>
                    <span className="meta num"> {c.phone ? phoneKo(c.phone) : "번호 없음"}</span>
                    <span className="meta" style={{ display: "block" }}>
                      {c.lastVisit ? `지난 방문 ${formatShortDateKo(c.lastVisit.slice(0, 10))}` : "방문 기록 없음"}
                    </span>
                  </span>
                </button>
              ))}
              <button type="button" className="cand" aria-pressed={f.customerId === "new"} onClick={() => pickCandidate("new")}>
                <span className="radio-dot" />
                <span className="main">
                  <span className="name">새 고객으로</span>
                  <span className="meta" style={{ display: "block" }}>
                    같은 이름의 다른 분이에요
                  </span>
                </span>
              </button>
            </div>
          )}
        </>
      )}

      {f.intent === "memo" ? (
        <Field label="메모" hint="고객 카드에 남아요. 예약은 만들지 않아요.">
          <textarea className="textarea" rows={4} value={f.noteBody} onChange={(e) => set("noteBody", e.target.value)} />
        </Field>
      ) : (
        <>
          {/* 날짜·시간 */}
          <div className="input-row">
            <Field label="날짜" state={stateOf("date")} error={errors.date}>
              <input className="input" type="date" value={f.date} onChange={(e) => set("date", e.target.value, "date")} />
            </Field>
            <Field label="시간" state={stateOf("time")} error={errors.time}>
              <input className="input" type="time" step={boot.branch.slotMinutes * 60} value={f.time} onChange={(e) => set("time", e.target.value, "time")} />
            </Field>
          </div>
          <div className="chips" style={{ marginTop: -8, marginBottom: 12 }}>
            {[0, 1, 2].map((n) => {
              const d = addDays(today, n);
              return (
                <button key={n} type="button" className="chip" aria-pressed={f.date === d} onClick={() => set("date", d, "date")}>
                  {["오늘", "내일", "모레"][n]}
                  <small>{`${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`}</small>
                </button>
              );
            })}
          </div>
          {isValidDate(f.date) && (
            <div className="when-big" style={{ marginBottom: 16 }}>
              <strong>{dateKo(f.date, today)}</strong>
              {endTime && (
                <>
                  {" "}
                  · {formatTimeKo(f.time)} – {formatTimeKo(endTime)}
                </>
              )}
            </div>
          )}
          {/* 겹침은 시간을 고르는 자리 바로 밑에 보여 준다. */}
          {overlaps.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <Notice kind="danger" icon="alert">
                <strong>이 시간에 겹치는 일정이 있어요.</strong>
                <ul>
                  {overlaps.map((o) => (
                    <li key={`${o.kind}${o.id}`}>
                      {timeKo(o.startAt)}–{timeKo(o.endAt)} {o.label}
                    </li>
                  ))}
                </ul>
                <div style={{ fontSize: 14, marginTop: 4 }}>그래도 넣을 수 있어요.</div>
              </Notice>
            </div>
          )}

          {/* 시술 */}
          <Group label="시술" state={stateOf("service")} hint={errors.service ? undefined : undefined}>
            <div className="chips">
              {activeMenu.map((m) => (
                <button key={m.id} type="button" className="chip" aria-pressed={!f.customService && f.menuItemId === m.id} onClick={() => pickMenu(m.id)}>
                  {m.name}
                  <small>{durationKo(m.durationMin)}</small>
                </button>
              ))}
              <button
                type="button"
                className="chip dashed"
                aria-pressed={f.customService}
                onClick={() => {
                  setF((p) => ({ ...p, customService: true, menuItemId: null }));
                  setTouched((t) => new Set(t).add("service"));
                }}
              >
                직접 쓰기
              </button>
            </div>
            {f.customService && (
              <input
                className="input"
                style={{ marginTop: 8 }}
                value={f.serviceName}
                placeholder="예: 상담, 붙임머리 제거"
                onChange={(e) => set("serviceName", e.target.value, "service")}
              />
            )}
            {errors.service && <div className="error">{errors.service}</div>}
          </Group>

          <div className="input-row">
            <Field label="걸리는 시간">
              <select className="select" value={f.durationMin} onChange={(e) => set("durationMin", Number(e.target.value))}>
                {durationOptions.map((d) => (
                  <option key={d} value={d}>
                    {durationKo(d)}
                  </option>
                ))}
              </select>
            </Field>
            {serviceStaff.length > 1 && (
              <Field label="담당">
                <select className="select" value={f.staffId ?? ""} onChange={(e) => set("staffId", e.target.value ? Number(e.target.value) : null)}>
                  <option value="">누구나</option>
                  {serviceStaff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>

          <Field label="메모">
            <textarea className="textarea" rows={2} value={f.memo} placeholder="예: 왼쪽 눈 예민, 리터치 할인" onChange={(e) => set("memo", e.target.value)} />
          </Field>

          {mode !== "edit" && (
            <Group label="어디서 온 예약">
              <div className="chips">
                {(r?.source === "web" ? [{ value: "web" as Channel, label: "웹 예약" }] : CHANNELS).map((c) => (
                  <button key={c.value} type="button" className="chip" aria-pressed={f.channel === c.value} onClick={() => set("channel", f.channel === c.value ? null : c.value)}>
                    {c.label}
                  </button>
                ))}
              </div>
            </Group>
          )}

          {mode !== "edit" && (
            <label className="check">
              <input type="checkbox" checked={smsPossible && f.sendSms} disabled={!smsPossible} onChange={(e) => set("sendSms", e.target.checked)} />
              <span>
                확정 문자 보내기
                <span className="sub">{smsPossible ? "손님 휴대폰으로 예약 확정 문자를 보내요." : "휴대폰 번호가 있어야 보낼 수 있어요."}</span>
                {smsPossible && f.sendSms && smsPreview && (
                  <span className="sms-preview" style={{ display: "block" }}>
                    {smsPreview.text}
                    <span className="cost">
                      {smsPreview.type === "SMS" ? "단문" : "장문"} · {smsPreview.cost}원
                    </span>
                  </span>
                )}
              </span>
            </label>
          )}
        </>
      )}
    </Sheet>
  );
}
