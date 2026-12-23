// 개발용: API 서버(3000)와 앱 화면 개발 서버(5173)를 함께 켠다. 브라우저에서 http://localhost:5173/app/ 을 연다.

import { spawn, type ChildProcess } from "node:child_process";

const children: ChildProcess[] = [];

function run(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): void {
  const child = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, ...env }, shell: process.platform === "win32" });
  child.on("exit", (code) => {
    console.log(`[${name}] 종료 (${code ?? "신호"})`);
    for (const c of children) if (c !== child) c.kill();
    process.exit(code ?? 0);
  });
  children.push(child);
}

run("서버", process.execPath, ["--env-file-if-exists=.env", "--watch", "server/index.ts"], { SERVE_APP: "0", PUBLIC_URL: process.env.PUBLIC_URL ?? "http://localhost:5173" });
run("앱", process.execPath, ["node_modules/vite/bin/vite.js"]);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    for (const c of children) c.kill(sig);
  });
}
