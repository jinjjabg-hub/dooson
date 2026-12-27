-- foreign_keys: off
-- 재방문 안내 문자: 시술을 받고 정한 기간(예: 3개월, 1년)이 지나면 광고 문자 수신에 동의한 고객에게 보낸다.

-- 시술별 규칙. menu_ids_json이 '[]'이면 모든 시술.
CREATE TABLE followup_rules (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  menu_ids_json TEXT NOT NULL DEFAULT '[]',
  after_amount INTEGER NOT NULL,
  after_unit TEXT NOT NULL CHECK (after_unit IN ('day', 'week', 'month', 'year')),
  template TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- 이 날(지점 현지 날짜) 전에 기간이 찬 방문에는 보내지 않는다. 규칙을 새로 만들었을 때 옛 손님에게 한꺼번에 가지 않게.
  start_date TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX followup_rules_branch ON followup_rules(branch_id);

-- 규칙마다 방문(예약) 하나에 한 번만 보낸다.
CREATE TABLE followup_sends (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  rule_id INTEGER NOT NULL REFERENCES followup_rules(id) ON DELETE CASCADE,
  reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (rule_id, reservation_id)
);

ALTER TABLE branches ADD COLUMN followup_time TEXT NOT NULL DEFAULT '11:00';
-- 광고 문자 끝에 붙이는 무료 수신거부 안내. 예: '무료거부 080-000-0000'. 비어 있으면 보내지 않는다.
ALTER TABLE branches ADD COLUMN followup_optout TEXT NOT NULL DEFAULT '';

-- 광고 문자 수신 동의를 언제 받았는지(UTC). 동의를 끄면 비운다.
ALTER TABLE customers ADD COLUMN ad_consent_at TEXT;
-- 웹 예약 신청에서 손님이 고른 광고 문자 동의. 확정할 때 고객 카드로 옮긴다.
ALTER TABLE reservations ADD COLUMN ad_consent INTEGER NOT NULL DEFAULT 0;

-- 문자 종류에 'followup'(재방문 안내)을 더한다. SQLite는 CHECK를 못 바꿔서 표를 새로 만든다.
CREATE TABLE messages_new (
  id INTEGER PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  kind TEXT NOT NULL CHECK (kind IN ('missed_call', 'reminder', 'confirm', 'followup', 'manual', 'test')),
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
INSERT INTO messages_new SELECT id, branch_id, kind, to_phone, customer_id, reservation_id, body, msg_type, status, provider, provider_id, error, cost_won, created_at FROM messages;
DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;
CREATE INDEX messages_branch_created ON messages(branch_id, created_at);
CREATE INDEX messages_branch_phone ON messages(branch_id, to_phone, kind);
