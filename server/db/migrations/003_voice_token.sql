-- 손 안 대고 예약 넣기: 시리 단축어처럼 로그인할 수 없는 곳에서 부르는 사람별 주소의 열쇠.
-- 이 열쇠로 넣은 예약은 그 사람이 넣은 것으로 남는다. 새로 만들면 옛 주소는 바로 못 쓴다.
ALTER TABLE users ADD COLUMN voice_token TEXT;
CREATE UNIQUE INDEX users_voice_token ON users(voice_token) WHERE voice_token IS NOT NULL;
