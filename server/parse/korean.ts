// 말이나 붙여넣은 글에서 예약 정보(이름, 날짜, 시간, 시술, 번호)를 규칙으로 뽑는다.
// AI 없이도 돌아가고, 빠르고, 돈이 들지 않는다. 확실하지 않은 칸은 unsure에 넣어 원장이 확인하게 한다.
//
// 지원하는 입력
//   - 통화 후 말로: "김민지 내일 세 시 속눈썹", "박서연님 12월 28일 오후 2시 반 젤네일 010 1234 5678"
//   - 네이버 예약 알림처럼 "라벨: 값" 줄로 된 글
//   - 카카오톡 대화 복사 ("[김민지] [오후 2:31] 내일 3시 될까요?")

import type { Channel, ParseField, Role, WeekHours } from "../../shared/types.ts";
import { addDays, daysBetween, isValidDate, startOfWeek, toMinutes, weekdayOf } from "../../shared/time.ts";
import { normalizePhone } from "../../shared/phone.ts";

export interface MenuRef {
  id: number;
  name: string;
  aliases: string;
}

export interface StaffRef {
  id: number;
  name: string;
  role: Role;
}

export interface ParseContext {
  today: string;
  nowTime?: string;
  hours: WeekHours;
  menu: MenuRef[];
  staff: StaffRef[];
  /** 이미 등록된 고객 이름인지. 이름 후보를 고를 때 가산점을 준다. */
  isKnownName?: (name: string) => boolean;
  shopName?: string;
}

export interface RuleParse {
  intent: "booking" | "memo";
  format: "free" | "labeled" | "kakao";
  name: string | null;
  phone: string | null;
  phoneTail: string | null;
  date: string | null;
  time: string | null;
  menuItemId: number | null;
  serviceText: string | null;
  staffId: number | null;
  memo: string;
  channel: Channel | null;
  unsure: ParseField[];
  note: string | null;
}

// ---------------------------------------------------------------- 숫자

const SINO_DIGITS: Record<string, number> = {
  영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9,
};

/** '이십사' → 24, '십이' → 12, '오' → 5 (99까지) */
export function parseSino(s: string): number | null {
  if (!/^[영공일이삼사오육륙칠팔구십]+$/.test(s)) return null;
  const i = s.indexOf("십");
  if (i === -1) return s.length === 1 ? SINO_DIGITS[s] : null;
  if (s.indexOf("십", i + 1) !== -1) return null;
  const tensPart = s.slice(0, i);
  const onesPart = s.slice(i + 1);
  const tens = tensPart === "" ? 1 : tensPart.length === 1 ? SINO_DIGITS[tensPart] : undefined;
  const ones = onesPart === "" ? 0 : onesPart.length === 1 ? SINO_DIGITS[onesPart] : undefined;
  if (tens === undefined || ones === undefined) return null;
  return tens * 10 + ones;
}

const NATIVE_HOURS: Record<string, number> = {
  한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12,
};

function numOrSino(s: string): number | null {
  return /^\d+$/.test(s) ? Number(s) : parseSino(s);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

// ---------------------------------------------------------------- 정규화

export function normalizeText(input: string): string {
  return input
    .normalize("NFC")
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ":")
    .replace(/[‐‑‒–—―－]/g, "-")
    .replace(/[〜～]/g, "~")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n");
}

// ---------------------------------------------------------------- 구간 표시

/** 이미 쓴 글자를 표시해서 같은 글자를 두 번 해석하지 않게 한다. */
class Spans {
  readonly text: string;
  private used: boolean[];
  constructor(text: string) {
    this.text = text;
    this.used = new Array(text.length).fill(false);
  }
  free(start: number, end: number): boolean {
    for (let i = start; i < end; i++) if (this.used[i]) return false;
    return true;
  }
  take(start: number, end: number): void {
    for (let i = start; i < end; i++) this.used[i] = true;
  }
  /** 아직 안 쓴 부분만 남긴 글 (쓴 부분은 공백으로) */
  rest(): string {
    let out = "";
    for (let i = 0; i < this.text.length; i++) out += this.used[i] ? " " : this.text[i];
    return out;
  }
}

interface Found<T> {
  value: T;
  start: number;
  end: number;
  unsure: boolean;
}

function* matches(text: string, re: RegExp): Generator<RegExpExecArray> {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  let m: RegExpExecArray | null;
  while ((m = g.exec(text)) !== null) {
    yield m;
    if (m[0].length === 0) g.lastIndex++;
  }
}

/** 여러 개가 나오면: 사이에 '~', '부터'가 있으면 범위로 보고 앞의 것을, 아니면 고쳐 말한 것으로 보고 뒤의 것을 고른다. */
function pickOne<T>(text: string, found: Found<T>[]): Found<T> | null {
  if (found.length === 0) return null;
  if (found.length === 1) return found[0];
  const a = found[0];
  const b = found[1];
  const between = text.slice(a.end, b.start);
  if (/~|부터|-\s*$|^\s*-/.test(between)) return a;
  return found[found.length - 1];
}

// ---------------------------------------------------------------- 전화번호

const MOBILE_RE = /(?<!\d)(01[016789])[-.\s]?(\d{3,4})[-.\s]?(\d{4})(?!\d)/;
const LANDLINE_RE = /(?<!\d)(0\d{1,2})[-.\s]?(\d{3,4})[-.\s]?(\d{4})(?!\d)/;
const SPOKEN_PHONE_RE = /공\s*일\s*[공일육칠팔구](?:\s*[공영일이삼사오육칠팔구]){7,8}/;
const TAIL_RE = /(?:뒷\s*자리|뒷\s*번호|끝\s*번호|끝\s*자리)\s*(?:는|은|가)?\s*(\d{4})(?!\d)/;

function findPhone(sp: Spans): { phone: string | null; tail: string | null } {
  const text = sp.text;
  for (const re of [MOBILE_RE, LANDLINE_RE]) {
    for (const m of matches(text, re)) {
      if (!sp.free(m.index, m.index + m[0].length)) continue;
      const phone = normalizePhone(m[0]);
      if (phone) {
        sp.take(m.index, m.index + m[0].length);
        return { phone, tail: null };
      }
    }
  }
  for (const m of matches(text, SPOKEN_PHONE_RE)) {
    const digits = m[0].replace(/\s/g, "").replace(/[공영일이삼사오육칠팔구]/g, (c) => String(SINO_DIGITS[c]));
    const phone = normalizePhone(digits);
    if (phone && sp.free(m.index, m.index + m[0].length)) {
      sp.take(m.index, m.index + m[0].length);
      return { phone, tail: null };
    }
  }
  for (const m of matches(text, TAIL_RE)) {
    if (!sp.free(m.index, m.index + m[0].length)) continue;
    sp.take(m.index, m.index + m[0].length);
    return { phone: null, tail: m[1] };
  }
  return { phone: null, tail: null };
}

// ---------------------------------------------------------------- 날짜

const WEEKDAY_CHARS = "일월화수목금토";
const SINO_NUM = "[일이삼사오육칠팔구십]{1,3}";

interface DateHit {
  date: string;
  unsure: boolean;
  /** 요일만 말했고 그게 오늘인 경우. 시간이 이미 지났으면 다음 주로 넘긴다. */
  bareWeekdayToday?: boolean;
}

function resolveMonthDay(month: number, day: number, today: string): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const year = Number(today.slice(0, 4));
  let date = `${year}-${pad2(month)}-${pad2(day)}`;
  if (!isValidDate(date)) return null;
  if (daysBetween(today, date) < -60) date = `${year + 1}-${pad2(month)}-${pad2(day)}`;
  return isValidDate(date) ? date : null;
}

function resolveDayOfMonth(day: number, today: string): string | null {
  if (day < 1 || day > 31) return null;
  const [y, m, d] = today.split("-").map(Number);
  if (day >= d) {
    const date = `${y}-${pad2(m)}-${pad2(day)}`;
    if (isValidDate(date)) return date;
  }
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const date = `${ny}-${pad2(nm)}-${pad2(day)}`;
  return isValidDate(date) ? date : null;
}

function resolveWeekday(target: number, modifier: string | undefined, today: string): DateHit {
  const mod = (modifier ?? "").replace(/\s/g, "");
  if (!mod) {
    const diff = (target - weekdayOf(today) + 7) % 7;
    return { date: addDays(today, diff), unsure: false, bareWeekdayToday: diff === 0 };
  }
  const monday = startOfWeek(today);
  const offset = target === 0 ? 6 : target - 1;
  let weeks = 0;
  if (/다다음주/.test(mod)) weeks = 2;
  else if (/다음주|담주|차주|오는주/.test(mod)) weeks = 1;
  const date = addDays(monday, weeks * 7 + offset);
  if (daysBetween(today, date) < 0) return { date: addDays(date, 7), unsure: true };
  return { date, unsure: false };
}

const DATE_PATTERNS: { re: RegExp; resolve: (m: RegExpExecArray, today: string) => DateHit | null }[] = [
  {
    // 2026.12.24 / 2026-12-24 / 2026년 12월 24일
    re: /(?<!\d)(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*(?:일|\.)?(?:\s*\(?[일월화수목금토]\)?)?/,
    resolve: (m) => {
      const date = `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
      return isValidDate(date) ? { date, unsure: false } : null;
    },
  },
  {
    // 12월 24일, 십이월 이십사일
    re: new RegExp(`(\\d{1,2}|${SINO_NUM})\\s*월\\s*(\\d{1,2}|${SINO_NUM})\\s*일(?:\\s*\\(?[일월화수목금토]\\)?(?:요일)?)?`),
    resolve: (m, today) => {
      const month = numOrSino(m[1]);
      const day = numOrSino(m[2]);
      if (month === null || day === null) return null;
      const date = resolveMonthDay(month, day, today);
      return date ? { date, unsure: false } : null;
    },
  },
  {
    // 12/24, 12/24(목), 12.24(목)
    re: /(?<![\d.:/])(\d{1,2})\s*(\/|\.)\s*(\d{1,2})(?![\d:.]|\s*(?:미리|mm|cm|%|컬|키로|kg))(\s*\(?[일월화수목금토]\)?)?/,
    resolve: (m, today) => {
      if (m[2] === "." && !m[4]) return null; // '12.5' 같은 숫자와 헷갈리지 않게, 점은 요일이 붙을 때만
      const date = resolveMonthDay(Number(m[1]), Number(m[3]), today);
      return date ? { date, unsure: false } : null;
    },
  },
  {
    // 다음 달 5일
    re: /(다음\s*달|담달|이번\s*달)\s*(\d{1,2})\s*일/,
    resolve: (m, today) => {
      const [y, mo] = today.split("-").map(Number);
      const next = /다음|담/.test(m[1]);
      const ny = next && mo === 12 ? y + 1 : y;
      const nm = next ? (mo === 12 ? 1 : mo + 1) : mo;
      const date = `${ny}-${pad2(nm)}-${pad2(Number(m[2]))}`;
      return isValidDate(date) ? { date, unsure: false } : null;
    },
  },
  {
    // 3일 뒤, 일주일 후, 2주 뒤
    re: /(?:(\d{1,2})\s*일|(일|이|삼|\d)\s*주일?|일주일)\s*(?:후|뒤)/,
    resolve: (m, today) => {
      if (m[1]) return { date: addDays(today, Number(m[1])), unsure: false };
      const weeks = m[2] ? (numOrSino(m[2]) ?? 1) : 1;
      return { date: addDays(today, weeks * 7), unsure: true };
    },
  },
  {
    // 25일
    re: /(?<![\d월./])(\d{1,2})\s*일(?![간째])(?!\s*(?:동안|정도|이상|이내|후|뒤))/,
    resolve: (m, today) => {
      const date = resolveDayOfMonth(Number(m[1]), today);
      return date ? { date, unsure: false } : null;
    },
  },
  {
    re: /내일\s*모레|낼\s*모레/,
    resolve: (_m, today) => ({ date: addDays(today, 2), unsure: false }),
  },
  { re: /오늘|금일/, resolve: (_m, today) => ({ date: today, unsure: false }) },
  { re: /내일|(?<![가-힣])낼(?![가-힣])/, resolve: (_m, today) => ({ date: addDays(today, 1), unsure: false }) },
  { re: /모레/, resolve: (_m, today) => ({ date: addDays(today, 2), unsure: false }) },
  { re: /글피/, resolve: (_m, today) => ({ date: addDays(today, 3), unsure: false }) },
  {
    // 다음 주 화요일, 이번주 금욜, 토요일
    re: /(이번\s*주|금주|다다음\s*주|다음\s*주|담주|차주|오는\s*주)?\s*([일월화수목금토])\s*(?:요일|욜)/,
    resolve: (m, today) => resolveWeekday(WEEKDAY_CHARS.indexOf(m[2]), m[1], today),
  },
];

function findDates(sp: Spans, today: string): Found<DateHit>[] {
  const found: Found<DateHit>[] = [];
  for (const p of DATE_PATTERNS) {
    for (const m of matches(sp.text, p.re)) {
      const start = m.index;
      const end = m.index + m[0].length;
      if (!sp.free(start, end)) continue;
      const hit = p.resolve(m, today);
      if (!hit) continue;
      sp.take(start, end);
      found.push({ value: hit, start, end, unsure: hit.unsure });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------- 시간

const PERIOD = "(오전|오후|아침|낮|점심|저녁|밤|새벽)";
const NATIVE = "(열두|열한|다섯|여섯|일곱|여덟|아홉|한|두|세|네|열)";
const SINO_MIN = "(오십오|사십오|삼십오|이십오|오십|사십|삼십|이십|십오|십|오)";
const HOUR_TAIL = "시(?![술간작켜키계험장청즌원적])";
const MIN_PART = `(?:\\s*(반)(?!\\s*영구)|\\s*(\\d{1,2})\\s*분|\\s*${SINO_MIN}\\s*분)?`;

const TIME_DIGIT_RE = new RegExp(`(?:${PERIOD}\\s*)?(?<![\\d.:])(\\d{1,2})\\s*${HOUR_TAIL}${MIN_PART}`);
const TIME_NATIVE_RE = new RegExp(`(?:${PERIOD}\\s*)?${NATIVE}\\s*${HOUR_TAIL}${MIN_PART}`);
const TIME_COLON_RE = new RegExp(`(?:${PERIOD}\\s*)?(?<![\\d.:])(\\d{1,2}):(\\d{2})(?!\\d)`);
const NOON_RE = /정오/;

interface TimeHit {
  hour: number;
  minute: number;
  period: string | null;
}

function findTimes(sp: Spans): Found<TimeHit>[] {
  const found: Found<TimeHit>[] = [];
  const add = (start: number, end: number, hit: TimeHit | null) => {
    if (!hit || hit.hour > 23 || hit.minute > 59 || !sp.free(start, end)) return;
    sp.take(start, end);
    found.push({ value: hit, start, end, unsure: false });
  };
  for (const m of matches(sp.text, TIME_COLON_RE)) {
    add(m.index, m.index + m[0].length, { hour: Number(m[2]), minute: Number(m[3]), period: m[1] ?? null });
  }
  for (const m of matches(sp.text, TIME_DIGIT_RE)) {
    add(m.index, m.index + m[0].length, {
      hour: Number(m[2]),
      minute: minutePart(m[3], m[4], m[5]),
      period: m[1] ?? null,
    });
  }
  for (const m of matches(sp.text, TIME_NATIVE_RE)) {
    // '네 시술'처럼 숫자가 아닌 말이 앞 글자에 붙어 있으면 건너뛴다.
    if (!m[1] && m.index > 0 && /[가-힣]/.test(sp.text[m.index - 1])) continue;
    add(m.index, m.index + m[0].length, {
      hour: NATIVE_HOURS[m[2]],
      minute: minutePart(m[3], m[4], m[5]),
      period: m[1] ?? null,
    });
  }
  for (const m of matches(sp.text, NOON_RE)) add(m.index, m.index + m[0].length, { hour: 12, minute: 0, period: "낮" });
  return found.sort((a, b) => a.start - b.start);
}

function minutePart(half: string | undefined, digits: string | undefined, sino: string | undefined): number {
  if (half) return 30;
  if (digits) return Number(digits);
  if (sino) return parseSino(sino) ?? 0;
  return 0;
}

function hoursOn(hours: WeekHours, date: string | null): [number, number] | null {
  if (date) {
    const h = hours[weekdayOf(date)];
    if (h) return [toMinutes(h[0]), toMinutes(h[1])];
  }
  let open = Infinity;
  let close = -Infinity;
  for (const h of hours) {
    if (!h) continue;
    open = Math.min(open, toMinutes(h[0]));
    close = Math.max(close, toMinutes(h[1]));
  }
  return Number.isFinite(open) ? [open, close] : null;
}

/** 오전·오후를 말하지 않았으면 영업시간을 보고 정한다. 둘 다 가능하면 확인 표시를 한다. */
export function resolveHour(hit: TimeHit, hours: WeekHours, date: string | null): { time: string; unsure: boolean } {
  const { hour, minute, period } = hit;
  const fmt = (h: number) => ({ time: `${pad2(h)}:${pad2(minute)}`, unsure: false });
  if (period) {
    if (["오전", "아침", "새벽"].includes(period)) return fmt(hour === 12 ? 0 : hour);
    if (hour === 12) return fmt(12);
    return fmt(hour < 12 ? hour + 12 : hour);
  }
  if (hour >= 13 || hour === 0) return fmt(hour);
  if (hour === 12) return fmt(12);
  const am = hour;
  const pm = hour + 12;
  const range = hoursOn(hours, date);
  if (range) {
    const [open, close] = range;
    const fits = (h: number) => h * 60 + minute >= open && h * 60 + minute < close;
    const a = fits(am);
    const p = fits(pm);
    if (a && !p) return fmt(am);
    if (p && !a) return fmt(pm);
    if (a && p) return { time: `${pad2(am >= 9 ? am : pm)}:${pad2(minute)}`, unsure: true };
  }
  return { time: `${pad2(hour <= 7 ? pm : am)}:${pad2(minute)}`, unsure: true };
}

// ---------------------------------------------------------------- 시술

function squash(s: string): string {
  return s.replace(/\s+/g, "").toLowerCase();
}

export interface MenuMatch {
  id: number;
  score: number;
  unsure: boolean;
  /** 원문에서 시술로 쓴 부분 */
  spans: [number, number][];
}

/** 띄어쓰기를 무시하고 찾되, 원문 위치를 돌려준다. */
function findSquashed(text: string, needle: string): [number, number] | null {
  if (!needle) return null;
  const idx: number[] = [];
  let squashed = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    squashed += text[i].toLowerCase();
    idx.push(i);
  }
  const at = squashed.indexOf(needle);
  if (at === -1) return null;
  return [idx[at], idx[at + needle.length - 1] + 1];
}

/**
 * 점수: 이름·별칭이 통째로 있으면 200+, 이름의 낱말이 모두 있으면 100+, 일부만 있으면 100 미만.
 * 200 미만이거나 비슷한 후보가 둘 이상이면 unsure로 표시해 원장이 고르게 한다.
 */
export function matchMenu(text: string, menu: MenuRef[]): MenuMatch | null {
  const scored: MenuMatch[] = [];
  for (const item of menu) {
    const keys = [item.name, ...item.aliases.split(/[,，、]/)].map((k) => squash(k)).filter((k) => k.length >= 1);
    let score = 0;
    let spans: [number, number][] = [];
    for (const key of keys) {
      if (key.length < 2) {
        // 한 글자 별칭('펌')은 띄어 쓴 낱말일 때만
        const re = new RegExp(`(^|[\\s,.])${escapeRe(key)}(?=$|[\\s,.]|(?:으로|로|요|이요|랑|하고))`, "i");
        const m = re.exec(text);
        if (m && 200 + key.length > score) {
          const s = m.index + m[1].length;
          score = 200 + key.length;
          spans = [[s, s + key.length]];
        }
        continue;
      }
      const at = findSquashed(text, key);
      if (at && 200 + key.length > score) {
        score = 200 + key.length;
        spans = [at];
      }
    }
    if (score < 200) {
      const allWords = item.name.split(/\s+/).filter(Boolean);
      const words = allWords.filter((w) => w.length >= 2);
      let partial = 0;
      const partSpans: [number, number][] = [];
      for (const w of words) {
        const at = findSquashed(text, squash(w));
        if (at) {
          partial += w.length * 10;
          partSpans.push(at);
        }
      }
      if (partial > 0) {
        // '속눈썹 펌'의 '펌'처럼 한 글자 낱말도 있어야 '모두 있음'으로 본다
        const shortOnes = allWords.filter((w) => w.length < 2);
        const all = partSpans.length === words.length && shortOnes.every((w) => findSquashed(text, squash(w)));
        score = all ? 100 + Math.min(partial, 99) : Math.min(partial, 99);
        spans = partSpans;
      }
    }
    if (score > 0) scored.push({ id: item.id, score, unsure: false, spans });
  }
  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  // 더 긴 이름 안에 들어 있는 후보('젤 제거' 안의 '젤')는 경쟁자로 치지 않는다
  const inside = (m: MenuMatch) => m.spans.every(([s, e]) => best.spans.some(([bs, be]) => s >= bs && e <= be));
  const second = scored.slice(1).find((m) => !inside(m));
  best.unsure = best.score < 200 || (!!second && (second.score >= 200 || second.score === best.score));
  return best;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------- 담당자

// '님'은 고객에게도 붙으므로 넣지 않는다. 직함이 붙을 때만 담당자로 본다.
const STAFF_SUFFIX = "(?:\\s*(?:쌤|선생님|샘|실장님|실장|원장님|원장|디자이너님|디자이너))";

function findStaff(sp: Spans, staff: StaffRef[]): number | null {
  if (staff.length <= 1) return null;
  for (const s of staff) {
    const given = s.name.length >= 3 ? s.name.slice(1) : s.name;
    for (const key of [s.name, given]) {
      if (key.length < 2) continue;
      const re = new RegExp(`(?<![가-힣])${escapeRe(key)}${STAFF_SUFFIX}`);
      for (const m of matches(sp.text, re)) {
        if (!sp.free(m.index, m.index + m[0].length)) continue;
        sp.take(m.index, m.index + m[0].length);
        return s.id;
      }
    }
  }
  const owner = staff.find((s) => s.role === "owner");
  if (owner) {
    for (const m of matches(sp.text, /원장님(?:이|께서|한테|이랑|으로)?/)) {
      if (!sp.free(m.index, m.index + m[0].length)) continue;
      sp.take(m.index, m.index + m[0].length);
      return owner.id;
    }
  }
  return null;
}

// ---------------------------------------------------------------- 이름

const SURNAMES = new Set(
  "김 이 박 최 정 강 조 윤 장 임 한 오 서 신 권 황 안 송 류 유 전 홍 고 문 양 손 배 백 허 남 심 노 하 곽 성 차 주 우 구 민 진 나 지 엄 채 원 천 방 공 현 함 변 염 여 추 도 소 석 선 설 마 길 연 위 표 명 기 반 라 왕 금 옥 육 인 맹 제 모 탁 국 어 은 편 용 예 경 봉 사 부 피 감 계 견 뇌 단 당 대 동 두 뢰 묵 범 빈 승 시 아 영 온 요 운 탄 태 판 팽 평 풍 필 학 호 화".split(
    " ",
  ),
);

/** 이름이 아닌데 2~4글자인 흔한 말 */
const NOT_NAMES = new Set(
  (
    "예약 예약이요 예약해 예약해줘 예약해주세요 예약할게요 예약부탁 잡아줘 잡아주세요 넣어줘 넣어주세요 해줘 해주세요 " +
    "부탁 부탁해 부탁해요 부탁드려요 시술 고객 고객님 손님 회원 회원님 신규 처음 첫방문 재방문 방문 오후 오전 이번 다음 " +
    "요일 내일 오늘 모레 그리고 같이 변경 취소 메모 전화 번호 연락처 확인 오신대요 오신대 오신다고 온대요 온다고 가능 " +
    "가능해요 가능할까요 될까요 되나요 괜찮아요 혹시 일단 원장님 선생님 실장님 디자이너 담당 추가 제거 친구 엄마 " +
    "동생 언니 딸 아들 남편 여자친구 남자친구 두명 두분 세명 한명 같이요 아니요 감사합니다 안녕하세요 문의 상담 " +
    "리터치 시간 날짜 이름 여기 거기 저기 지금 이따 나중 다시 그냥 바로 네네 그럼 근데 그래서 하고 해서 정도 정도로 " +
    "다음주 이번주 담주 주말 평일 저녁 아침 점심 새벽 정오 오늘은 내일은 예약은 시간은 마감 가능한 시간대 빈시간 " +
    "아까 이제 그러면 아니 그거 이거 저거 그게 이게 우리 제가 저는 나는 그분 이분 저분 성함 이름은 성함은 " +
    "반영구 속눈썹 눈썹 아이라인 입술 헤어라인 네일 젤네일 페디 패디 페디큐어 매니큐어 케어 관리 피부 피부관리 " +
    "왁싱 제모 연장 리터치 붙임머리 두피 마사지 필링 리프팅 수분 미백 여드름 압출 각질 손톱 발톱 아트 컬러 " +
    "그라데이션 프렌치 오프 래쉬 래시 클리닉 염색 커트 드라이 젤 원컬러 연장술 시술은 시술로"
  ).split(/\s+/),
);

const NAME_SUFFIX_RE = /^(.+?)(고객님|고객|회원님|님|씨|손님)$/;
/** 이름 끝에 거의 오지 않는 조사 — 떼어 낸 쪽을 이름으로 본다 */
const STRONG_PARTICLE_RE = /^([가-힣]{2,4}?)(이가|이는|이를|이랑|이요|께서|에게|한테|하고|에서|가|를|을|는|도|랑|요|에)$/;
/** 이름 끝에도 오는 글자(하은, 지은, 영이) — 떼기 전 모양을 먼저 본다 */
const WEAK_PARTICLE_RE = /^([가-힣]{2,4}?)(이|은)$/;
const VERB_ENDING_RE = /(세요|까요|해요|어요|아요|니다|네요|죠|게요|래요|대요|해줘|줘요)$/;

interface NameCandidate {
  name: string;
  score: number;
  start: number;
}

function findName(sp: Spans, ctx: ParseContext): { name: string; unsure: boolean; start: number; end: number } | null {
  const rest = sp.rest();
  const tokens: { tok: string; start: number }[] = [];
  for (const m of matches(rest, /[가-힣A-Za-z]+(?:\s+(?:님|씨|고객님|고객|회원님))?/)) {
    tokens.push({ tok: m[0], start: m.index });
  }
  const candidates: NameCandidate[] = [];
  // 앞에 붙은 군말('네', '한테')은 건너뛰고 첫 낱말을 찾는다. 이름은 보통 맨 앞에 말한다.
  const firstIdx = tokens.findIndex(({ tok }) => !MEMO_DROP.has(tok) && !NOT_NAMES.has(tok));
  tokens.forEach(({ tok, start }, i) => {
    let base = tok.replace(/\s+/g, "");
    let signal = 0;
    const suffix = NAME_SUFFIX_RE.exec(base);
    if (suffix && suffix[1].length >= 2) {
      base = suffix[1];
      signal = 3;
    } else if (i + 1 < tokens.length && /^(고객님|고객|회원님|님|씨|손님)$/.test(tokens[i + 1].tok)) {
      signal = 3;
    }
    if (VERB_ENDING_RE.test(base) && signal === 0) return;
    const forms: { form: string; bonus: number }[] = [{ form: base, bonus: 0 }];
    if (signal === 0) {
      const strong = STRONG_PARTICLE_RE.exec(base);
      const weak = WEAK_PARTICLE_RE.exec(base);
      if (strong) {
        forms[0].bonus = -2;
        forms.push({ form: strong[1], bonus: 1 });
      } else if (weak) {
        forms.push({ form: weak[1], bonus: -1 });
      }
    }
    for (const { form, bonus } of forms) {
      const latin = /^[A-Za-z]{2,20}$/.test(form);
      if (!/^[가-힣]{2,4}$/.test(form) && !(signal >= 3 && latin)) continue;
      if (NOT_NAMES.has(form)) continue;
      let s = signal + bonus;
      if (form.length === 3 && SURNAMES.has(form[0])) s += 2;
      else if (form.length === 4 && SURNAMES.has(form[0])) s += 1;
      else if (form.length === 2 && signal >= 3) s += 1;
      if (ctx.isKnownName?.(form)) s += 3;
      if (i === firstIdx) s += 1;
      candidates.push({ name: form, score: s, start });
    }
  });
  candidates.sort((a, b) => b.score - a.score || a.start - b.start);
  const best = candidates[0];
  if (!best || best.score < 2) return null;
  const tokenAt = tokens.find((t) => t.start === best.start)!;
  return { name: best.name, unsure: best.score < 3, start: best.start, end: best.start + tokenAt.tok.length };
}

// ---------------------------------------------------------------- 메모

/** 메모에 남길 필요 없는 말 */
const MEMO_DROP = new Set(
  (
    "예약 예약이요 예약은 예약을 예약해 예약해줘 예약해주세요 예약할게요 예약해요 잡아줘 잡아주세요 넣어줘 넣어주세요 " +
    "부탁 부탁해 부탁해요 부탁드려요 해주세요 해줘 고객님 고객 회원님 손님 님 씨 시술 시술로 시술은 시술을 " +
    "말고 대신 그리고 그럼 근데 일단 혹시 네 예 아 음 어 좀 그냥 이요 입니다 이에요 예요 있어요 " +
    "에 로 으로 은 는 이 가 을 를 요 오 시 분 반 주 에서 까지 한테 에게 께 이랑 랑 하고 와 과 도"
  ).split(/\s+/),
);
const MEMO_VERB_RE = /(?:온대|온다|오신대|오신다|오세요|올게|온다고|오신다고|받으려|받을게|받는대|한대|할게|하신대|하려고|될까|되나|가능)[가-힣]*$/;

function leftoverMemo(rest: string): string {
  const tokens = rest
    .replace(/[,!?~·:()\[\]/|]+|(?<!\d)\.|\.(?!\d)/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => !MEMO_DROP.has(t) && !MEMO_VERB_RE.test(t) && !VERB_ENDING_RE.test(t))
    .map((t) => (t.length > 2 ? t.replace(/(으로|이요)$/, "") : t));
  const cleaned = tokens.join(" ").trim();
  return /[가-힣A-Za-z0-9]{2,}/.test(cleaned) ? cleaned : "";
}

// ---------------------------------------------------------------- 카카오톡, 라벨 글

const KAKAO_PC_RE = /^\[([^\]]{1,30})\]\s*\[(?:오전|오후)\s*\d{1,2}:\d{2}\]\s*(.*)$/;
const KAKAO_MOBILE_RE = /^\d{4}[년.]\s*\d{1,2}[월.]\s*\d{1,2}[일.]?\s*(?:오전|오후)\s*\d{1,2}:\d{2},\s*([^:]{1,30}?)\s*:\s*(.*)$/;

interface KakaoMessage {
  sender: string;
  body: string;
}

function parseKakao(text: string): KakaoMessage[] | null {
  const out: KakaoMessage[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    const m = KAKAO_PC_RE.exec(t) ?? KAKAO_MOBILE_RE.exec(t);
    if (m) out.push({ sender: m[1].trim(), body: m[2].trim() });
    else if (out.length > 0 && t && !/^-{3,}|^\d{4}년 \d{1,2}월 \d{1,2}일/.test(t)) out[out.length - 1].body += " " + t;
  }
  return out.length > 0 ? out : null;
}

const LABELS: { field: "name" | "phone" | "datetime" | "service" | "memo" | "staff"; keys: string[] }[] = [
  { field: "name", keys: ["예약자명", "예약자이름", "예약자", "고객명", "고객이름", "성함", "이름", "방문자", "이용자", "신청자", "예약고객"] },
  { field: "phone", keys: ["예약자연락처", "휴대폰번호", "휴대전화", "휴대폰", "핸드폰", "전화번호", "연락처", "전화"] },
  { field: "datetime", keys: ["이용일시", "예약일시", "방문일시", "예약일자", "이용일자", "이용날짜", "예약날짜", "방문날짜", "일시", "날짜", "이용일", "예약일", "방문일", "예약시간", "이용시간", "방문시간", "시간"] },
  { field: "service", keys: ["예약상품", "이용상품", "상품명", "상품", "메뉴", "시술명", "시술", "서비스", "옵션"] },
  { field: "memo", keys: ["고객요청사항", "요청사항", "요청", "메모", "남기는말", "비고", "추가요청"] },
  { field: "staff", keys: ["담당자", "담당디자이너", "디자이너", "담당"] },
];

type LabelField = (typeof LABELS)[number]["field"];

/** 라벨 낱말. 긴 것부터 맞춰 본다('상품명'이 '상품'보다 먼저). */
const LABEL_KEYS = LABELS.flatMap((l) => l.keys.map((key) => ({ key, field: l.field }))).sort((a, b) => b.key.length - a.key.length);
const LABEL_FIELD = new Map(LABEL_KEYS.map(({ key, field }) => [key, field]));
// 한 줄에 라벨이 여럿 있어도('예약자: 강예린 / 연락처: 010…') 각각 찾는다. '[네이버 예약]' 같은 머리말 뒤에 와도 된다.
const INLINE_LABEL_RE = new RegExp(
  `(?<![가-힣A-Za-z])\\[?(${LABEL_KEYS.map(({ key }) => [...key].join("\\s?")).join("|")})\\]?\\s*[:：]`,
  "g",
);
const VALUE_TRIM_RE = /^[\s/|,·]+|[\s/|,·]+$/g;

// 라벨 낱말은 이름이 아니다('예약자: …'에서 '예약자'를 이름으로 읽지 않게)
for (const { key } of LABEL_KEYS) {
  if (key.length >= 2 && key.length <= 4) NOT_NAMES.add(key);
  MEMO_DROP.add(key);
}

function parseLabeled(text: string): Partial<Record<LabelField, string>> | null {
  const out: Partial<Record<LabelField, string>> = {};
  let count = 0;
  for (const line of text.split("\n")) {
    const hits = [...line.matchAll(INLINE_LABEL_RE)];
    hits.forEach((m, i) => {
      const field = LABEL_FIELD.get(m[1].replace(/\s+/g, ""));
      if (!field) return;
      const end = i + 1 < hits.length ? hits[i + 1].index : line.length;
      const value = line.slice(m.index + m[0].length, end).replace(VALUE_TRIM_RE, "");
      if (!value) return;
      if (field === "datetime" && out.datetime) out.datetime += " " + value;
      else if (!out[field]) out[field] = value;
      count++;
    });
  }
  return count >= 2 ? out : null;
}

/** 이름 칸 값에서 이름만 남긴다. '강예린 / 010-…', '최수아님 (첫방문)' → 이름. 이름 같지 않으면 null. */
function labeledName(value: string): string | null {
  const head = value.replace(/\(.*?\)|\[.*?\]/g, " ").split(/[/|,·\d]/)[0];
  const name = head.trim().replace(/\s+(님|씨|고객님|고객|회원님)$/, "$1").replace(NAME_SUFFIX_RE, "$1").trim();
  if (!/^(?:[가-힣]{2,5}|[A-Za-z][A-Za-z\s]{1,29})$/.test(name)) return null;
  if (NOT_NAMES.has(name)) return null;
  return name;
}

// ---------------------------------------------------------------- 전체

/** 글 하나에서 날짜·시간·시술·번호를 찾아 쓴 부분을 표시한다. */
function extractCore(sp: Spans, ctx: ParseContext) {
  const phone = findPhone(sp);
  const dates = findDates(sp, ctx.today);
  const times = findTimes(sp);
  const menuHit = matchMenu(sp.rest(), ctx.menu);
  if (menuHit) for (const [s, e] of menuHit.spans) sp.take(s, e);
  const staffId = findStaff(sp, ctx.staff);
  return { phone, date: pickOne(sp.text, dates), time: pickOne(sp.text, times), menuHit, staffId };
}

function finishDateTime(
  dateHit: Found<DateHit> | null,
  timeHit: Found<TimeHit> | null,
  ctx: ParseContext,
  unsure: Set<ParseField>,
): { date: string | null; time: string | null } {
  let date = dateHit?.value.date ?? null;
  if (dateHit?.unsure) unsure.add("date");
  let time: string | null = null;
  if (timeHit) {
    const r = resolveHour(timeHit.value, ctx.hours, date);
    time = r.time;
    if (r.unsure) unsure.add("time");
  }
  // 요일만 말했는데 오늘이고, 그 시간이 이미 지났으면 다음 주
  if (date && dateHit?.value.bareWeekdayToday && time && ctx.nowTime && time <= ctx.nowTime) {
    date = addDays(date, 7);
  }
  return { date, time };
}

export function parseBookingText(input: string, ctx: ParseContext): RuleParse {
  const text = normalizeText(input).trim();
  const unsure = new Set<ParseField>();
  let note: string | null = null;
  if (/취소/.test(text)) note = "취소 요청 같아요. 해당 예약을 찾아 취소해 주세요.";
  else if (/(변경|바꿔|바꾸|옮겨|미뤄|당겨)/.test(text)) note = "시간 변경 요청 같아요. 기존 예약이 있으면 그 예약을 고쳐 주세요.";

  // 1) 카카오톡 대화
  const kakao = parseKakao(text);
  if (kakao) {
    const ownerNames = new Set([...ctx.staff.map((s) => s.name), ctx.shopName ?? "", "나", "회원님"].filter(Boolean));
    const customer = kakao.find((m) => !ownerNames.has(m.sender) && ![...ownerNames].some((n) => m.sender.includes(n)));
    const body = kakao.map((m) => m.body).join("\n");
    const sp = new Spans(body);
    const core = extractCore(sp, ctx);
    const { date, time } = finishDateTime(core.date, core.time, ctx, unsure);
    let name: string | null = null;
    if (customer) {
      const cleaned = customer.sender.replace(/[^가-힣A-Za-z\s]/g, "").replace(NAME_SUFFIX_RE, "$1").trim();
      name = cleaned || customer.sender;
      if (!/^[가-힣]{2,4}$/.test(name)) unsure.add("name");
    }
    const menuItemId = core.menuHit?.id ?? null;
    if (core.menuHit?.unsure) unsure.add("service");
    return {
      intent: "booking",
      format: "kakao",
      name,
      phone: core.phone.phone,
      phoneTail: core.phone.tail,
      date,
      time,
      menuItemId,
      serviceText: null,
      staffId: core.staffId,
      memo: "",
      channel: "kakao",
      unsure: [...unsure],
      note,
    };
  }

  // 2) "라벨: 값" 글 (네이버 예약 알림 등)
  const labeled = parseLabeled(text);
  if (labeled) {
    const pieces = [labeled.datetime ?? "", labeled.service ?? "", labeled.phone ?? "", labeled.staff ?? ""].join("\n");
    const sp = new Spans(pieces);
    const core = extractCore(sp, ctx);
    // 라벨에서 못 찾은 것은 글 전체에서 다시 찾는다
    const whole = new Spans(text);
    const fallback = !core.date || !core.time || !core.menuHit || !core.phone.phone ? extractCore(whole, ctx) : null;
    const { date, time } = finishDateTime(core.date ?? fallback?.date ?? null, core.time ?? fallback?.time ?? null, ctx, unsure);
    const menuHit = core.menuHit ?? fallback?.menuHit ?? null;
    if (menuHit?.unsure) unsure.add("service");
    let name = labeled.name ? labeledName(labeled.name) : null;
    if (!name) {
      const found = findName(whole, ctx);
      name = found?.name ?? null;
      if (found?.unsure) unsure.add("name");
    }
    const phone = (labeled.phone ? normalizePhone(labeled.phone) : null) ?? core.phone.phone ?? fallback?.phone.phone ?? null;
    return {
      intent: "booking",
      format: "labeled",
      name,
      phone,
      phoneTail: null,
      date,
      time,
      menuItemId: menuHit?.id ?? null,
      serviceText: menuHit ? null : (labeled.service ?? null),
      staffId: core.staffId,
      memo: labeled.memo ?? "",
      channel: /네이버|naver|N\s*예약|스마트\s*플레이스/i.test(text) ? "naver" : /카카오|카톡/.test(text) ? "kakao" : "other",
      unsure: [...unsure],
      note,
    };
  }

  // 3) 말로 한 문장
  const flat = text.replace(/\n+/g, " ");
  const sp = new Spans(flat);
  const core = extractCore(sp, ctx);
  const { date, time } = finishDateTime(core.date, core.time, ctx, unsure);
  if (core.menuHit?.unsure) unsure.add("service");
  const nameHit = findName(sp, ctx);
  if (nameHit) {
    sp.take(nameHit.start, nameHit.end);
    if (nameHit.unsure) unsure.add("name");
  }
  const memo = leftoverMemo(sp.rest());
  const hasWhen = !!date || !!time;
  const intent = !hasWhen && !core.menuHit && (nameHit || core.phone.phone) && memo ? "memo" : "booking";
  return {
    intent,
    format: "free",
    name: nameHit?.name ?? null,
    phone: core.phone.phone,
    phoneTail: core.phone.tail,
    date,
    time,
    menuItemId: core.menuHit?.id ?? null,
    serviceText: null,
    staffId: core.staffId,
    memo,
    channel: null,
    unsure: [...unsure],
    note,
  };
}

export function missingFields(p: { name: string | null; date: string | null; time: string | null; menuItemId: number | null }): ParseField[] {
  const out: ParseField[] = [];
  if (!p.name) out.push("name");
  if (!p.date) out.push("date");
  if (!p.time) out.push("time");
  if (!p.menuItemId) out.push("service");
  return out;
}
