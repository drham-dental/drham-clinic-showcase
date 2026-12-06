# 원내 메신저 앱 이미지 (화면 빌드 + 서버). 버전 고정.
# 비밀값은 이미지에 넣지 않는다 — 실행할 때 env 파일로만 받는다.

FROM node:26.12.1-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY db/package.json db/
RUN npm ci --no-audit --no-fund
COPY apps apps
RUN npm run build

FROM node:26.12.1-bookworm-slim AS runtime
ENV NODE_ENV=production TZ=Asia/Seoul
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY db/package.json db/
RUN npm ci --omit=dev --workspace apps/server --include-workspace-root=false --no-audit --no-fund \
 && npm cache clean --force
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/messenger/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "apps/server/dist/main.js"]
