// 예약표: 위에는 이번 주(날마다 예약 수), 아래에는 고른 날의 시간표.
// 빈 곳을 누르면 그 시간에 예약을 넣거나 시간을 막는다. 겹친 예약은 빨간 테두리.

import { useMemo, useState } from "react";
import type { Reservation, ScheduleData, TimeBlock } from "../../../shared/types.ts";
import { addDays, formatDateKo, formatTimeKo, fromMinutes, isValidTime, splitDateTime, startOfWeek, toMinutes, weekdayOf, WEEKDAYS_KO } from "../../../shared/time.ts";
import { api } from "../lib/api.ts";
import { timeKo } from "../lib/format.ts";
import { useAction, useApp, useData } from "../lib/store.tsx";
import { BookingCard } from "../components/BookingCard.tsx";
import { Icon } from "../components/Icon.tsx";
import { openReservation } from "../components/ReservationSheet.tsx";
import { ConfirmSheet, ErrorBox, Field, Group, Loading, ScreenHead, Sheet, Switch } from "../components/ui.tsx";
import { useNow } from "./Today.tsx";

const PX = 1.1; // 1분 = 1.1px, 1시간 = 66px
let remembered: string | null = null;

type Col = { key: string; staffId: number | null; label: string; color: string | null };

export function Schedule() {
  const app = useApp();
  const { boot, today, serviceStaff } = app;
  const [selected, setSelectedState] = useState(() => remembered ?? today);
  const setSelected = (d: string) => {
    remembered = d;
    setSelectedState(d);
  };
  const weekStart = startOfWeek(selected);
  const weekEnd = addDays(weekStart, 6);
  const { data, error, reload } = useData<ScheduleData>(`/schedule?from=${weekStart}&to=${weekEnd}`);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const byDay = useMemo(() => {
    const m = new Map<string, Reservation[]>();
    for (const r of data?.reservations ?? []) {
      if (!r.startAt) continue;
      const d = r.startAt.slice(0, 10);
      m.set(d, [...(m.get(d) ?? []), r]);
    }
    return m;
  }, [data]);

  const dayRes = byDay.get(selected) ?? [];
  const dayBlocks = (data?.blocks ?? []).filter((b) => b.startAt < `${addDays(selected, 1)}T00:00` && b.endAt > `${selected}T00:00`);
  const allDay = dayBlocks.filter((b) => b.startAt <= `${selected}T00:00` && b.endAt >= `${addDays(selected, 1)}T00:00`);
  const m = Number(weekStart.slice(5, 7));
  // 시간표를 내려도 무슨 날인지 보이게, 붙어 있는 머리글에 고른 날을 쓴다.
  const selectedYear = selected.slice(0, 4) !== today.slice(0, 4) ? `${Number(selected.slice(0, 4))}년 ` : "";
  const endDay = Number(weekEnd.slice(8));
  const endMonth = Number(weekEnd.slice(5, 7));

  return (
    <>
      <ScreenHead
        title="예약표"
        sub={`${selectedYear}${formatDateKo(selected)}`}
        actions={
          selected !== today ? (
            <button className="btn sm" onClick={() => setSelected(today)}>
              오늘
            </button>
          ) : undefined
        }
      />
      <div className="screen-body">
        <div className="week-nav">
          <button className="icon-btn" aria-label="지난주" onClick={() => setSelected(addDays(selected, -7))}>
            <Icon name="left" />
          </button>
          <div className="label num">
            {m}월 {Number(weekStart.slice(8))}일 – {endMonth !== m ? `${endMonth}월 ` : ""}
            {endDay}일
          </div>
          <button className="icon-btn" aria-label="다음 주" onClick={() => setSelected(addDays(selected, 7))}>
            <Icon name="right" />
          </button>
        </div>
        <div className="week">
          {days.map((d) => {
            const list = byDay.get(d) ?? [];
            const booked = list.filter((r) => r.status !== "requested").length;
            const asks = list.some((r) => r.status === "requested");
            const clash = list.some((r) => r.status === "confirmed" && r.overlaps.length > 0);
            const closed = !boot.branch.hours[weekdayOf(d)];
            return (
              <button
                key={d}
                className={`day-cell${closed ? " closed" : ""}${d === today ? " today" : ""}`}
                aria-pressed={d === selected}
                aria-label={`${formatDateKo(d)} 예약 ${booked}건`}
                onClick={() => setSelected(d)}
              >
                <span className="wd">{WEEKDAYS_KO[weekdayOf(d)]}</span>
                <span className="d">{Number(d.slice(8))}</span>
                <span className="n num">{booked ? `${booked}건` : closed ? "휴무" : ""}</span>
                {(asks || clash) && <span className="alert" style={clash ? { background: "var(--danger)" } : undefined} />}
              </button>
            );
          })}
        </div>

        <div className="section-title" style={{ marginTop: 20 }}>
          {formatDateKo(selected)}
          <span className="count">{dayRes.filter((r) => r.status !== "requested").length ? `예약 ${dayRes.filter((r) => r.status !== "requested").length}건` : ""}</span>
          <button className="link-btn end" onClick={() => app.open((close) => <BlockSheet date={selected} onClose={close} />)}>
            시간 막기
          </button>
        </div>

        {allDay.map((b) => (
          <button key={b.id} className="notice" style={{ width: "100%", marginBottom: 8, textAlign: "left" }} onClick={() => app.open((close) => <BlockInfo b={b} onClose={close} />)}>
            <Icon name="ban" />
            <span style={{ flex: 1 }}>
              하루 막음{b.staffId ? ` (${app.staffById.get(b.staffId)?.name ?? "직원"})` : ""}
              {b.reason ? ` · ${b.reason}` : ""}
            </span>
          </button>
        ))}

        {error && !data ? (
          <ErrorBox text={error} onRetry={reload} />
        ) : !data ? (
          <Loading />
        ) : (
          <DayGrid key={selected} date={selected} reservations={dayRes} blocks={dayBlocks.filter((b) => !allDay.includes(b))} staffCols={serviceStaff.length > 1} />
        )}
      </div>
    </>
  );
}

function layout<T extends { s: number; e: number }>(items: T[]): (T & { lane: number; lanes: number })[] {
  const sorted = [...items].sort((a, b) => a.s - b.s || b.e - a.e);
  const out: (T & { lane: number; lanes: number })[] = [];
  let cluster: (T & { lane: number; lanes: number })[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -1;
  const flush = () => {
    for (const it of cluster) it.lanes = laneEnds.length;
    out.push(...cluster);
    cluster = [];
    laneEnds = [];
    clusterEnd = -1;
  };
  for (const it of sorted) {
    if (cluster.length && it.s >= clusterEnd) flush();
    let lane = laneEnds.findIndex((end) => end <= it.s);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(it.e);
    } else laneEnds[lane] = it.e;
    cluster.push({ ...it, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, it.e);
  }
  flush();
  return out;
}

/** 시간 눈금: 첫 줄과 낮 12시에만 오전·오후를 붙인다. */
function hourLabel(min: number, first: boolean): string {
  const h = Math.floor(min / 60);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return first || h === 12 ? `${h < 12 ? "오전" : "오후"} ${h12}시` : `${h12}시`;
}

function minutesIn(date: string, dateTime: string): number {
  const { date: d, time } = splitDateTime(dateTime);
  if (d < date) return 0;
  if (d > date) return 24 * 60;
  return toMinutes(time);
}

function DayGrid({ date, reservations, blocks, staffCols }: { date: string; reservations: Reservation[]; blocks: TimeBlock[]; staffCols: boolean }) {
  const app = useApp();
  const { boot, serviceStaff, staffById, today } = app;
  const now = useNow(boot.branch.timezone);
  const hours = boot.branch.hours[weekdayOf(date)];
  const openMin = hours ? toMinutes(hours[0]) : null;
  const closeMin = hours ? toMinutes(hours[1]) : null;

  let from = openMin ?? 10 * 60;
  let to = closeMin ?? 19 * 60;
  for (const r of reservations) {
    if (!r.startAt || !r.endAt) continue;
    from = Math.min(from, minutesIn(date, r.startAt));
    to = Math.max(to, minutesIn(date, r.endAt));
  }
  from = Math.max(0, Math.floor(from / 60) * 60);
  to = Math.min(24 * 60, Math.ceil(to / 60) * 60);
  const height = (to - from) * PX;

  const cols: Col[] = staffCols
    ? [
        ...serviceStaff.map((s) => ({ key: `s${s.id}`, staffId: s.id, label: s.name, color: s.color })),
        ...(reservations.some((r) => r.staffId === null || !serviceStaff.some((s) => s.id === r.staffId))
          ? [{ key: "none", staffId: null, label: "담당 미정", color: null }]
          : []),
      ]
    : [{ key: "all", staffId: null, label: "", color: null }];

  const colOf = (staffId: number | null) => (staffCols ? (cols.find((c) => c.staffId === staffId) ?? cols.find((c) => c.key === "none")!) : cols[0]);

  const tapEmpty = (e: React.MouseEvent<HTMLDivElement>, col: Col) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const min = from + (e.clientY - rect.top) / PX;
    const slot = boot.branch.slotMinutes;
    const snapped = Math.max(from, Math.min(to - slot, Math.floor(min / slot) * slot));
    app.open((close) => <SlotSheet date={date} time={fromMinutes(snapped)} staffId={col.staffId} onClose={close} />);
  };

  const lines: number[] = [];
  for (let t = from; t <= to; t += 30) lines.push(t);

  return (
    <div className="grid-wrap">
      {staffCols && (
        <div className="grid-head">
          {cols.map((c) => (
            <div key={c.key}>
              {c.color && <span className="swatch" style={{ background: c.color }} />}
              {c.label}
            </div>
          ))}
        </div>
      )}
      <div className="day-grid" style={{ height }}>
        <div className="hours">
          {lines
            .filter((t) => t % 60 === 0 && t < to)
            .map((t, i) => (
              // 맨 위 시각은 선 위로 반쯤 잘리지 않게 선 바로 아래에 둔다.
              <span key={t} style={t === from ? { top: 3, transform: "none" } : { top: (t - from) * PX }}>
                {hourLabel(t, i === 0)}
              </span>
            ))}
        </div>
        <div className="cols">
          {cols.map((col) => {
            const items = layout(
              reservations
                .filter((r) => r.startAt && r.endAt && colOf(r.staffId) === col)
                .map((r) => ({ r, s: minutesIn(date, r.startAt!), e: minutesIn(date, r.endAt!) })),
            );
            const colBlocks = blocks.filter((b) => (staffCols ? b.staffId === null || b.staffId === col.staffId : true));
            return (
              <div key={col.key} className="col" onClick={(e) => tapEmpty(e, col)}>
                {lines.map((t) => (
                  <div key={t} className={`hour-line${t % 60 ? " half" : ""}`} style={{ top: (t - from) * PX }} />
                ))}
                {openMin !== null && openMin > from && <div className="closed-zone" style={{ top: 0, height: (openMin - from) * PX }} />}
                {closeMin !== null && closeMin < to && <div className="closed-zone" style={{ top: (closeMin - from) * PX, height: (to - closeMin) * PX }} />}
                {!hours && <div className="closed-zone" style={{ top: 0, height }} />}
                {colBlocks.map((b) => {
                  const s = Math.max(from, minutesIn(date, b.startAt));
                  const e = Math.min(to, minutesIn(date, b.endAt));
                  if (e <= s) return null;
                  return (
                    <button
                      key={`b${b.id}`}
                      className="ev block"
                      style={{ top: (s - from) * PX, height: (e - s) * PX - 2, left: 2, right: 2 }}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        app.open((close) => <BlockInfo b={b} onClose={close} />);
                      }}
                    >
                      <div className="n">{b.reason || "막은 시간"}</div>
                    </button>
                  );
                })}
                {items.map(({ r, s, e, lane, lanes }) => {
                  const staff = r.staffId ? staffById.get(r.staffId) : undefined;
                  const color = staff?.color;
                  const h = Math.max((e - s) * PX - 2, 24);
                  const cls = r.status === "requested" ? " requested" : r.status === "completed" || r.status === "no_show" ? " done" : "";
                  return (
                    <button
                      key={r.id}
                      className={`ev${cls}${r.status === "confirmed" && r.overlaps.length ? " clash" : ""}`}
                      style={{
                        top: (s - from) * PX + 1,
                        height: h,
                        left: `calc(${(lane / lanes) * 100}% + 2px)`,
                        width: `calc(${100 / lanes}% - 4px)`,
                        ...(color && r.status !== "requested" ? { borderLeftColor: color, background: `${color}14` } : {}),
                      }}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        openReservation(app, r);
                      }}
                    >
                      <div className="n">
                        {r.status === "requested" ? "신청 · " : ""}
                        {r.customerName ?? "이름 없음"}
                      </div>
                      {h > 40 && <div className="s">{r.serviceName ?? "시술 미정"}</div>}
                      {h > 58 && (
                        <div className="tm">
                          {timeKo(r.startAt)}–{timeKo(r.endAt).replace(/^오[전후] /, "")}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
          {date === today && now.minutes >= from && now.minutes <= to && <div className="now-mark" style={{ top: (now.minutes - from) * PX }} />}
        </div>
      </div>
    </div>
  );
}

function SlotSheet({ date, time, staffId, onClose }: { date: string; time: string; staffId: number | null; onClose: () => void }) {
  const [stage, setStage] = useState<"menu" | "book" | "block">("menu");
  if (stage === "book") return <BookingCard mode="new" prefill={{ date, time, staffId }} onClose={onClose} />;
  if (stage === "block") return <BlockSheet date={date} start={time} staffId={staffId} onClose={onClose} />;
  return (
    <Sheet title={`${formatDateKo(date)} ${formatTimeKo(time)}`} onClose={onClose}>
      <div style={{ display: "grid", gap: 8, paddingBottom: 8 }}>
        <button className="btn big primary block" onClick={() => setStage("book")}>
          <Icon name="plus" /> 이 시간에 예약 넣기
        </button>
        <button className="btn big block" onClick={() => setStage("block")}>
          <Icon name="ban" /> 이 시간 막기
        </button>
      </div>
    </Sheet>
  );
}

const REASONS = ["점심", "개인 일정", "휴무", "교육"];

function BlockSheet({ date: initialDate, start, staffId: initialStaff, onClose }: { date: string; start?: string; staffId?: number | null; onClose: () => void }) {
  const app = useApp();
  const { serviceStaff } = app;
  const { busy, run } = useAction();
  const [date, setDate] = useState(initialDate);
  const [allDay, setAllDay] = useState(!start);
  const [from, setFrom] = useState(start ?? "12:00");
  const [to, setTo] = useState(() => fromMinutes(Math.min(toMinutes(start ?? "12:00") + 60, 23 * 60 + 59)));
  const [staffId, setStaffId] = useState<number | null>(serviceStaff.length > 1 ? (initialStaff ?? null) : null);
  const [reason, setReason] = useState("");

  const submit = async () => {
    const ok = await run(() =>
      api("/blocks", { body: { staffId, date, startTime: allDay ? null : from, endTime: allDay ? null : to, reason: reason.trim() } }),
    );
    if (!ok) return;
    app.toast("시간을 막았어요. 웹 예약에서도 빠져요.");
    app.refresh();
    onClose();
  };

  return (
    <Sheet
      title="시간 막기"
      onClose={onClose}
      footer={
        <button className="btn big primary block" disabled={busy || (!allDay && (!isValidTime(from) || !isValidTime(to) || from >= to))} onClick={submit}>
          막기
        </button>
      }
    >
      <Field label="날짜">
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <div className="switch-row" style={{ padding: "0 0 12px" }}>
        <div className="main" style={{ fontWeight: 600 }}>
          하루 종일
        </div>
        <Switch checked={allDay} onChange={setAllDay} label="하루 종일" />
      </div>
      {!allDay && (
        <div className="input-row">
          <Field label="부터">
            <input className="input" type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="까지">
            <input className="input" type="time" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
      )}
      {serviceStaff.length > 1 && (
        <Group label="누구의 시간">
          <div className="chips">
            <button type="button" className="chip" aria-pressed={staffId === null} onClick={() => setStaffId(null)}>
              가게 전체
            </button>
            {serviceStaff.map((s) => (
              <button key={s.id} type="button" className="chip" aria-pressed={staffId === s.id} onClick={() => setStaffId(s.id)}>
                <span className="swatch" style={{ background: s.color }} />
                {s.name}
              </button>
            ))}
          </div>
        </Group>
      )}
      <Field label="사유 (손님에게는 안 보여요)">
        <input className="input" value={reason} maxLength={50} placeholder="예: 점심" onChange={(e) => setReason(e.target.value)} />
      </Field>
      <div className="chips" style={{ marginTop: -8 }}>
        {REASONS.map((r) => (
          <button key={r} type="button" className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>
            {r}
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function BlockInfo({ b, onClose }: { b: TimeBlock; onClose: () => void }) {
  const app = useApp();
  const { run } = useAction();
  const s = splitDateTime(b.startAt);
  const e = splitDateTime(b.endAt);
  const whole = s.time === "00:00" && e.time === "00:00";
  return (
    <ConfirmSheet
      title={b.reason || "막은 시간"}
      body={
        <>
          {formatDateKo(s.date)} {whole ? "하루 종일" : `${formatTimeKo(s.time)} – ${formatTimeKo(e.time)}`}
          {b.staffId ? ` · ${app.staffById.get(b.staffId)?.name ?? "직원"}` : " · 가게 전체"}
        </>
      }
      confirmLabel="막은 시간 풀기"
      onClose={onClose}
      onConfirm={async () => {
        const ok = await run(() => api(`/blocks/${b.id}`, { method: "DELETE" }));
        if (!ok) return;
        app.toast("막은 시간을 풀었어요.");
        app.refresh();
        onClose();
      }}
    />
  );
}
