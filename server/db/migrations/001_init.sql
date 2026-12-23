-- 두손 초기 스키마
-- 원칙: 모든 업무 기록에 branch_id(지점)를 붙인다. 가맹점이 늘어도 구조를 다시 만들지 않는다.
-- 시각: 예약·막은 시간은 지점 현지 시각 'YYYY-MM-DDTHH:MM' 문자열, 기록 시각(created_at 등)은 UTC ISO 문자열.

CREATE TABLE brands (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE branches (
  id INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL REFERENCES brands(id),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  phone TEXT,
  address TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'Asia/Seoul',
  -- 요일별 영업시간 JSON 배열, 0=일요일. 예: [null, ["10:00","20:00"], ...] (null = 휴무)
  hours_json TEXT NOT NULL,
  slot_minutes INTEGER NOT NULL DEFAULT 30,
  booking_capacity INTEGER NOT NULL DEFAULT 1,
  booking_lead_minutes INTEGER NOT NULL DEFAULT 120,
  booking_days_ahead INTEGER NOT NULL DEFAULT 30,
  booking_notice TEXT NOT NULL DEFAULT '',
  web_booking_enabled INTEGER NOT NULL DEFAULT 1,
  sms_sender TEXT,
  missed_call_enabled INTEGER NOT NULL DEFAULT 0,
  missed_call_template TEXT NOT NULL,
  reminder_enabled INTEGER NOT NULL DEFAULT 1,
  reminder_time TEXT NOT NULL DEFAULT '10:00',
  reminder_template TEXT NOT NULL,
  confirm_sms_default INTEGER NOT NULL DEFAULT 1,
  confirm_template TEXT NOT NULL,
  hook_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  name TEXT NOT NULL,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#c2410c',
  does_service INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY, -- 토큰의 sha256
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX sessions_user ON sessions(user_id);

-- 시술 메뉴
CREATE TABLE menu_items (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  price INTEGER,
  retouch_days INTEGER,
  aliases TEXT NOT NULL DEFAULT '',
  web_bookable INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX menu_items_branch ON menu_items(branch_id, active, sort);

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  phone TEXT, -- 숫자만. 예: 01012345678
  sms_opt_out INTEGER NOT NULL DEFAULT 0,
  ad_consent INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX customers_branch_phone ON customers(branch_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX customers_branch_name ON customers(branch_id, name);

CREATE TABLE customer_notes (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  input TEXT NOT NULL DEFAULT 'text' CHECK (input IN ('text', 'voice')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX customer_notes_customer ON customer_notes(customer_id);

CREATE TABLE reservations (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  customer_phone TEXT,
  menu_item_id INTEGER REFERENCES menu_items(id),
  service_name TEXT,
  staff_id INTEGER REFERENCES users(id),
  start_at TEXT,
  end_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'requested', 'confirmed', 'completed', 'cancelled', 'no_show')),
  source TEXT NOT NULL CHECK (source IN ('voice', 'capture', 'paste', 'manual', 'web')),
  channel TEXT CHECK (channel IN ('phone', 'naver', 'kakao', 'web', 'visit', 'other')),
  memo TEXT NOT NULL DEFAULT '',
  raw_text TEXT, -- 인식 원본. 확정하면 지운다.
  parse_json TEXT,
  request_token TEXT UNIQUE,
  created_by INTEGER REFERENCES users(id),
  confirmed_by INTEGER REFERENCES users(id),
  confirmed_at TEXT,
  reminder_status TEXT CHECK (reminder_status IN ('sent', 'skipped', 'failed')),
  reminder_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX reservations_branch_start ON reservations(branch_id, start_at);
CREATE INDEX reservations_branch_status ON reservations(branch_id, status);
CREATE INDEX reservations_customer ON reservations(customer_id);

-- 쉬는 시간, 휴무일
CREATE TABLE time_blocks (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  staff_id INTEGER REFERENCES users(id), -- NULL이면 샵 전체
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX time_blocks_branch_start ON time_blocks(branch_id, start_at);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  kind TEXT NOT NULL CHECK (kind IN ('missed_call', 'reminder', 'confirm', 'manual', 'test')),
  to_phone TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  reservation_id INTEGER REFERENCES reservations(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  msg_type TEXT NOT NULL CHECK (msg_type IN ('SMS', 'LMS')),
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  provider TEXT NOT NULL,
  provider_id TEXT,
  error TEXT,
  cost_won REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX messages_branch_created ON messages(branch_id, created_at);
CREATE INDEX messages_branch_phone ON messages(branch_id, to_phone, kind);

CREATE TABLE missed_calls (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  phone TEXT NOT NULL,
  called_at TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  sms_result TEXT NOT NULL,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  source TEXT NOT NULL DEFAULT 'forward' CHECK (source IN ('forward', 'manual')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX missed_calls_branch_called ON missed_calls(branch_id, called_at);

CREATE TABLE inquiries (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  body TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX inquiries_branch_status ON inquiries(branch_id, status);

-- 부재중 문자를 보내지 않을 번호 (가족, 거래처 등)
CREATE TABLE excluded_numbers (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  phone TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (branch_id, phone)
);

CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE app_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
