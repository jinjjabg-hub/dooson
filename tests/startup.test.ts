// 진짜 node로 서버를 켜 본다. 테스트 도구는 모듈을 알아서 맞춰 주기 때문에, 이 검사가 없으면
// 'node server/index.ts'에서만 나는 오류(모듈 내보내기 차이 등)를 놓친다.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "dooson-start-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function runNode(args: string[], env: Record<string, string>, until: RegExp, timeoutMs = 15_000): Promise<{ out: string; kill: () => void }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`시간 초과:\n${out}`));
    }, timeoutMs);
    const onData = (b: Buffer) => {
      out += b.toString();
      if (until.test(out)) {
        clearTimeout(timer);
        resolve({ out, kill: () => child.kill() });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (!until.test(out)) reject(new Error(`종료 코드 ${code}:\n${out}`));
    });
  });
}

describe("서버 켜기", () => {
  it("node server/index.ts 로 켜지고 /healthz에 답한다", async () => {
    const { out, kill } = await runNode(
      ["server/index.ts"],
      { PORT: "0", DB_PATH: join(dir, "start.db"), SERVE_APP: "0", JOBS_ENABLED: "0", ANTHROPIC_API_KEY: "", AI_ENABLED: "0" },
      /두손 서버: http:\/\/localhost:(\d+)/,
    );
    try {
      const port = /localhost:(\d+)/.exec(out)![1];
      const res = await fetch(`http://localhost:${port}/healthz`);
      expect(await res.json()).toEqual({ ok: true });
    } finally {
      kill();
    }
  });

  it("관리 명령이 돈다", async () => {
    const { out } = await runNode(["scripts/admin.ts", "list"], { DB_PATH: join(dir, "start.db") }, /샵|없어요/);
    expect(out).toMatch(/아직 만든 샵이 없어요|예약 페이지/);
    const backup = await runNode(["scripts/admin.ts", "backup", join(dir, "b", "copy.db")], { DB_PATH: join(dir, "start.db") }, /백업했어요/);
    expect(existsSync(join(dir, "b", "copy.db"))).toBe(true);
    expect(backup.out).toContain("copy.db");
  });
});
