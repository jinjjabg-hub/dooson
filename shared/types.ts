// 서버 API가 주고받는 모양. 웹앱도 같은 타입을 쓴다.

export type Role = "owner" | "staff";
export type ReservationStatus = "draft" | "requested" | "confirmed" | "completed" | "cancelled" | "no_show";
export type ReservationSource = "voice" | "capture" | "paste" | "manual" | "web";
export type Channel = "phone" | "naver" | "kakao" | "web" | "visit" | "other";
export type ParseField = "name" | "date" | "time" | "service";

/** 요일별 영업시간. 0=일요일. null이면 휴무. */
export type WeekHours = (null | [string, string])[];

export const STATUS_LABEL: Record<ReservationStatus, string> = {
  draft: "초안",
  requested: "신청",
  confirmed: "확정",
  completed: "완료",
  cancelled: "취소",
  no_show: "노쇼",
};

export const SOURCE_LABEL: Record<ReservationSource, string> = {
  voice: "말로",
  capture: "캡처",
  paste: "붙여넣기",
  manual: "직접",
  web: "웹 예약",
};

export const CHANNEL_LABEL: Record<Channel, string> = {
  phone: "전화",
  naver: "네이버",
  kakao: "카톡",
  web: "웹",
  visit: "방문",
  other: "기타",
};

export interface Me {
  id: number;
  name: string;
  role: Role;
  login: string;
  color: string;
  /** 서비스 운영자: 가입 코드를 만들 수 있다 */
  operator: boolean;
}

export interface BranchInfo {
  id: number;
  name: string;
  slug: string;
  phone: string | null;
  address: string;
  timezone: string;
  hours: WeekHours;
  slotMinutes: number;
  bookingUrl: string;
  /** 웹 예약을 확정할 때 확정 문자를 보내는 게 기본인지 */
  confirmSmsDefault: boolean;
}

/** 원장만 보는 설정 */
export interface BranchSettings extends BranchInfo {
  bookingCapacity: number;
  bookingLeadMinutes: number;
  bookingDaysAhead: number;
  bookingNotice: string;
  webBookingEnabled: boolean;
  smsSender: string | null;
  missedCallEnabled: boolean;
  missedCallTemplate: string;
  reminderEnabled: boolean;
  reminderTime: string;
  reminderTemplate: string;
  confirmTemplate: string;
  hookUrl: string;
  /** 재방문 안내 문자를 보내는 시각(지점 현지, 08:00~20:59) */
  followupTime: string;
  /** 광고 문자 끝에 붙는 무료 수신거부 안내. 비어 있으면 재방문 안내를 보내지 않는다. */
  followupOptout: string;
}

export type FollowupUnit = "day" | "week" | "month" | "year";

/** 재방문 안내 규칙: 이 시술을 받고 이만큼 지나면 이 문구를 보낸다. */
export interface FollowupRule {
  id: number;
  name: string;
  /** 비어 있으면 모든 시술 */
  menuIds: number[];
  afterAmount: number;
  afterUnit: FollowupUnit;
  template: string;
  enabled: boolean;
  /** 이 날 전에 기간이 찬 방문에는 보내지 않는다(지점 현지 날짜). */
  startDate: string;
  sentCount: number;
}

export interface FollowupOverview {
  rules: FollowupRule[];
  /** 광고 문자 수신에 동의한 고객 수 */
  consentCount: number;
  customerCount: number;
}

export interface MenuItem {
  id: number;
  name: string;
  durationMin: number;
  price: number | null;
  retouchDays: number | null;
  aliases: string;
  webBookable: boolean;
  active: boolean;
  sort: number;
}

export interface StaffMember {
  id: number;
  name: string;
  role: Role;
  color: string;
  doesService: boolean;
  active: boolean;
  login?: string;
}

export interface Bootstrap {
  me: Me;
  branch: BranchInfo;
  settings: BranchSettings | null; // 직원에게는 null
  menu: MenuItem[];
  staff: StaffMember[];
  today: string;
  version: number;
  features: { ai: boolean; push: boolean; smsProvider: string };
}

/** 업체에 주는 가입 코드. 운영자만 본다. */
export interface SignupCode {
  id: number;
  code: string;
  /** 누르면 코드가 채워진 가입 화면이 열리는 주소 */
  url: string;
  label: string;
  /** 가맹점 코드면 본점 이름, 별개 업체면 null */
  brandName: string | null;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  status: "open" | "used" | "expired" | "stopped";
  /** 이 코드로 가입한 샵 */
  shops: string[];
}

export interface SignupCodeOverview {
  codes: SignupCode[];
  brands: { id: number; name: string; shops: string[] }[];
}

export interface CustomerCandidate {
  id: number;
  name: string;
  phone: string | null;
  lastVisit: string | null;
}

export interface ParseMeta {
  engine: "rules" | "ai" | "rules+ai";
  intent: "booking" | "memo";
  missing: ParseField[];
  unsure: ParseField[];
  customerCandidates: CustomerCandidate[];
  note: string | null;
  /** 들은 날짜·시각. 하나만 들었을 때도 확인 카드에 채워 두려고 따로 둔다. */
  date: string | null;
  time: string | null;
  /** 들은 시술이 메뉴에 없을 때 그 말 */
  serviceText: string | null;
}

export interface Reservation {
  id: number;
  status: ReservationStatus;
  source: ReservationSource;
  channel: Channel | null;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  menuItemId: number | null;
  serviceName: string | null;
  staffId: number | null;
  startAt: string | null;
  endAt: string | null;
  memo: string;
  rawText: string | null;
  parse: ParseMeta | null;
  createdAt: string;
  confirmedAt: string | null;
  reminderStatus: "sent" | "skipped" | "failed" | null;
  createdByName: string | null;
  overlaps: OverlapInfo[];
}

export interface OverlapInfo {
  id: number;
  kind: "reservation" | "block";
  label: string;
  startAt: string;
  endAt: string;
}

export interface TimeBlock {
  id: number;
  staffId: number | null;
  startAt: string;
  endAt: string;
  reason: string;
}

export interface MissedCall {
  id: number;
  phone: string;
  calledAt: string;
  customerId: number | null;
  customerName: string | null;
  smsResult: string;
  smsResultLabel: string;
  status: "open" | "done";
  source: "forward" | "manual";
  followUp: "booked" | "inquiry" | "none";
}

export interface Inquiry {
  id: number;
  name: string;
  phone: string;
  body: string;
  customerId: number | null;
  status: "open" | "done";
  createdAt: string;
}

export interface TodayData {
  date: string;
  reservations: Reservation[];
  pending: Reservation[];
  missedCalls: MissedCall[];
  inquiries: Inquiry[];
}

export interface ScheduleData {
  from: string;
  to: string;
  reservations: Reservation[];
  blocks: TimeBlock[];
}

export interface CustomerListItem {
  id: number;
  name: string;
  phone: string | null;
  lastVisit: string | null;
  visitCount: number;
  nextVisit: string | null;
}

export interface CustomerNote {
  id: number;
  body: string;
  input: "text" | "voice";
  createdAt: string;
  createdByName: string | null;
}

export interface CustomerCard {
  id: number;
  name: string;
  phone: string | null;
  smsOptOut: boolean;
  adConsent: boolean;
  /** 광고 문자 동의를 받은 때(UTC ISO) */
  adConsentAt: string | null;
  createdAt: string;
  notes: CustomerNote[];
  upcoming: Reservation[];
  history: Reservation[];
  stats: { visits: number; noShows: number; cancels: number };
  retouchDue: { date: string; serviceName: string } | null;
}

export interface MessageLog {
  id: number;
  kind: "missed_call" | "reminder" | "confirm" | "followup" | "manual" | "test";
  toPhone: string;
  body: string;
  msgType: "SMS" | "LMS";
  /** test: 시험 상태라 실제로는 보내지 않음 */
  status: "sent" | "failed" | "test";
  costWon: number;
  error: string | null;
  createdAt: string;
}

export interface ImportRow {
  name: string;
  phone: string | null;
  memo: string;
  status: "new" | "duplicate_existing" | "duplicate_in_file" | "invalid";
  reason?: string;
}

export interface ApiError {
  error: string;
}
