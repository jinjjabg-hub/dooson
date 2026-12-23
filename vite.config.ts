import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 원장 앱(PWA)은 /app/ 아래에서 열린다. 개발 중에는 API·웹 예약 페이지를 서버(3000)로 넘긴다.
const server = "http://localhost:3000";

export default defineConfig({
  root: "web",
  base: "/app/",
  plugins: [react()],
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
    target: "es2022",
  },
  server: {
    port: 5173,
    proxy: {
      "/api": server,
      "/hooks": server,
      "/healthz": server,
      "^/b/": server,
    },
  },
});
