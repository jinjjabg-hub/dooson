// 날짜·시간 도우미. 서버와 웹앱이 같이 쓴다.
// 예약 시각은 지점 현지 시각 문자열('YYYY-MM-DD', 'HH:MM', 'YYYY-MM-DDTHH:MM')로 다룬다.
// 한국은 서머타임이 없어서 현지 시각끼리의 더하기·빼기를 UTC 계산으로 해도 안전하다.

export const DEFAULT_TZ = "Asia/Seoul";
export const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"] as const;

export interface LocalNow {
  date: string;
  time: string;
  dateTime: string;
  weekday: number;
  minutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(tz, f);
  }
  return f;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** 지점 시간대 기준의 지금. */
export function localNow(tz: string = DEFAULT_TZ, at: Date = new Date()): LocalNow {
  const parts: Record<string, string> = {};
  for (const p of formatterFor(tz).formatToParts(at)) parts[p.type] = p.value;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const hour = parts.hour === "24" ? "00" : parts.hour;
  const time = `${hour}:${parts.minute}`;
  return { date, time, dateTime: `${date}T${time}`, weekday: weekdayOf(date), minutes: toMinutes(time) };
}

/** UTC ISO 시각을 지점 현지 'YYYY-MM-DDTHH:MM'으로. */
export function isoToLocal(iso: string, tz: string = DEFAULT_TZ): string {
  return localNow(tz, new Date(iso)).dateTime;
}

function localMs(dateTime: string): number {
  const [date, time] = dateTime.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return Date.UTC(y, m - 1, d, hh, mm);
}

/** 지점 현지 'YYYY-MM-DDTHH:MM'을 UTC ISO로. 기록 시각(created_at 등)과 비교할 때 쓴다. */
export function localToIso(dateTime: string, tz: string = DEFAULT_TZ): string {
  const target = localMs(dateTime);
  let guess = target;
  for (let i = 0; i < 2; i++) guess += target - localMs(localNow(tz, new Date(guess)).dateTime);
  return new Date(guess).toISOString();
}

function utcMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

export function addDays(date: string, n: number): string {
  return new Date(utcMs(date) + n * 86_400_000).toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  return new Date(utcMs(date)).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((utcMs(to) - utcMs(from)) / 86_400_000);
}

export function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function fromMinutes(min: number): string {
  return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
}

export function addMinutes(dateTime: string, n: number): string {
  const [date, time] = dateTime.split("T");
  const total = toMinutes(time) + n;
  const dayShift = Math.floor(total / 1440);
  const rest = ((total % 1440) + 1440) % 1440;
  return `${addDays(date, dayShift)}T${fromMinutes(rest)}`;
}

export function minutesBetween(from: string, to: string): number {
  const a = splitDateTime(from);
  const b = splitDateTime(to);
  return daysBetween(a.date, b.date) * 1440 + toMinutes(b.time) - toMinutes(a.time);
}

export function splitDateTime(dateTime: string): { date: string; time: string } {
  const [date, time] = dateTime.split("T");
  return { date, time };
}

export function isValidDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidTime(s: unknown): s is string {
  return typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

export function isValidDateTime(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const [date, time] = s.split("T");
  return isValidDate(date) && isValidTime(time);
}

/** 그 주의 월요일. */
export function startOfWeek(date: string): string {
  const wd = weekdayOf(date);
  return addDays(date, wd === 0 ? -6 : 1 - wd);
}

/** 두 구간이 겹치는가. 끝 시각은 포함하지 않는다(15:00에 끝나는 예약과 15:00에 시작하는 예약은 안 겹친다). */
export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** '12월 24일 (목)' */
export function formatDateKo(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}월 ${d}일 (${WEEKDAYS_KO[weekdayOf(date)]})`;
}

/** '12/24(목)' — 문자처럼 짧아야 할 때 */
export function formatShortDateKo(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${WEEKDAYS_KO[weekdayOf(date)]})`;
}

/** '오후 3:00' */
export function formatTimeKo(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const ampm = h < 12 ? "오전" : "오후";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${ampm} ${h12}:${pad(m)}`;
}

/** '오후 3시', '오후 3시 30분' — 문자 안내용 */
export function formatTimeKoSpoken(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const ampm = h < 12 ? "오전" : "오후";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${ampm} ${h12}시` : m === 30 ? `${ampm} ${h12}시 반` : `${ampm} ${h12}시 ${m}분`;
}

/** 영업시간 요약. 예: '월~토 10:00-20:00, 일 휴무' */
export function describeHours(hours: (null | [string, string])[]): string {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const groups: { days: number[]; value: string }[] = [];
  for (const d of order) {
    const h = hours[d];
    const value = h ? `${h[0]}-${h[1]}` : "휴무";
    const last = groups[groups.length - 1];
    if (last && last.value === value) last.days.push(d);
    else groups.push({ days: [d], value });
  }
  return groups
    .map((g) => {
      const first = WEEKDAYS_KO[g.days[0]];
      const label = g.days.length === 1 ? first : `${first}~${WEEKDAYS_KO[g.days[g.days.length - 1]]}`;
      return `${label} ${g.value}`;
    })
    .join(", ");
}

/** 오늘·내일·모레면 그 말을, 아니면 null */
export function relativeDayKo(date: string, today: string): string | null {
  const diff = daysBetween(today, date);
  if (diff === 0) return "오늘";
  if (diff === 1) return "내일";
  if (diff === 2) return "모레";
  if (diff === -1) return "어제";
  return null;
}
