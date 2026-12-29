-- 업체마다 따로 주는 가입 코드. 운영자만 만든다.
-- brand_id가 있으면 그 브랜드의 가맹점으로, 없으면 별개 업체로 가입한다.
CREATE TABLE signup_codes (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE, -- 줄표 없이 소문자
  brand_id INTEGER REFERENCES brands(id),
  label TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  stopped INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

-- 어떤 코드로 들어온 샵인지
ALTER TABLE branches ADD COLUMN signup_code_id INTEGER REFERENCES signup_codes(id);

-- 서비스 운영자. 처음 만든 샵의 원장이 맡는다.
ALTER TABLE users ADD COLUMN is_operator INTEGER NOT NULL DEFAULT 0;
UPDATE users SET is_operator = 1 WHERE id = (SELECT MIN(id) FROM users WHERE role = 'owner');
