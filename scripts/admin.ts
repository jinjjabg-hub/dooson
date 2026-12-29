// 관리 명령.
//   npm run admin -- list                               샵과 계정 목록
//   npm run admin -- reset-password <아이디> <새비밀번호>   비밀번호를 잊었을 때
//   npm run admin -- operator <아이디>                    운영자(가입 코드를 만드는 원장) 바꾸기
//   npm run admin -- vapid                              푸시 알림 공개키 보기
//   npm run admin -- backup [파일]                       DB 백업(서버가 켜져 있어도 됨)

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "../server/config.ts";
import { openDb } from "../server/db/index.ts";
import { resetPassword } from "../server/domain/users.ts";

const [cmd, ...args] = process.argv.slice(2);
const config = loadConfig();
const db = openDb(config.dbPath);

switch (cmd) {
  case "list": {
    const branches = db.prepare("SELECT id, name, slug FROM branches ORDER BY id").all() as { id: number; name: string; slug: string }[];
    if (!branches.length) console.log("아직 만든 샵이 없어요. 앱을 열어 첫 샵을 만드세요.");
    for (const b of branches) {
      console.log(`[${b.id}] ${b.name}  예약 페이지: ${config.publicUrl}/b/${b.slug}`);
      const users = db.prepare("SELECT login, name, role, active FROM users WHERE branch_id = ? ORDER BY id").all(b.id) as {
        login: string;
        name: string;
        role: string;
        active: number;
      }[];
      for (const u of users) console.log(`    ${u.role === "owner" ? "원장" : "직원"} ${u.name} (아이디 ${u.login})${u.active ? "" : " · 꺼짐"}`);
    }
    break;
  }
  case "reset-password": {
    const [login, password] = args;
    if (!login || !password) {
      console.error("사용법: npm run admin -- reset-password <아이디> <새비밀번호>");
      process.exitCode = 1;
      break;
    }
    try {
      const ok = await resetPassword(db, login, password);
      console.log(ok ? "비밀번호를 바꿨어요. 다른 기기의 로그인은 끊었어요." : "그 아이디를 찾지 못했어요.");
      if (!ok) process.exitCode = 1;
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    }
    break;
  }
  case "operator": {
    const login = (args[0] ?? "").trim().toLowerCase();
    const user = db.prepare("SELECT id, name FROM users WHERE login = ? AND role = 'owner' AND active = 1").get(login) as { id: number; name: string } | undefined;
    if (!user) {
      console.error("그 아이디의 원장을 찾지 못했어요. 사용법: npm run admin -- operator <아이디>");
      process.exitCode = 1;
      break;
    }
    db.prepare("UPDATE users SET is_operator = (id = ?)").run(user.id);
    console.log(`이제 ${user.name} 님이 운영자예요. 설정 › 가입 코드가 보여요.`);
    break;
  }
  case "vapid": {
    const row = db.prepare("SELECT value FROM app_kv WHERE key = 'vapid'").get() as { value: string } | undefined;
    console.log(row ? `공개키: ${(JSON.parse(row.value) as { publicKey: string }).publicKey}` : "아직 키가 없어요. 서버를 한 번 켜면 만들어져요.");
    break;
  }
  case "backup": {
    const target = args[0] ?? `data/backup/dooson-${new Date().toISOString().slice(0, 10)}.db`;
    mkdirSync(dirname(target), { recursive: true });
    await db.backup(target);
    console.log(`백업했어요: ${target}`);
    break;
  }
  default:
    console.log("명령: list | reset-password <아이디> <새비밀번호> | operator <아이디> | vapid | backup [파일]");
}
db.close();
