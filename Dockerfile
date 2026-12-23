# 두손 서버 이미지. 사장님 앱(PWA)을 빌드해 넣고, 서버는 node가 .ts 파일을 바로 실행한다.
#   docker build -t dooson .
#   docker run -d --name dooson -p 3000:3000 --env-file .env -v dooson-data:/app/data dooson

FROM node:22-bookworm-slim AS build
WORKDIR /app
# better-sqlite3 미리 빌드된 파일을 못 받을 때 직접 빌드할 도구
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY scripts/admin.ts ./scripts/admin.ts
RUN mkdir -p /app/data && chown node:node /app/data
USER node
# 예약 DB가 여기 있다. 꼭 볼륨으로 붙이고 백업하세요.
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/index.ts"]
