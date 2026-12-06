# 서버(app) 이미지. 병원 서버는 x86 미니 PC라 linux/amd64로 만든다(Concept 결정 A-2).
# 빌드(운영): 저장소 맨 위 폴더에서  docker build --platform linux/amd64 -f apps/api/Dockerfile -t dental-app .
# 미리보기(가짜 데이터): docker compose -f compose.preview.yml up --build  (preview 단계를 쓴다, README 참고)
FROM node:26.12.1-slim@sha256:36793bcbb160a6a16cede1e62b93f84e26b78a972a8a4c0b879c1c12f22761ec AS base
WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm install -g pnpm@10.28.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/engine/package.json packages/engine/
COPY packages/shared/package.json packages/shared/
COPY packages/security/package.json packages/security/
COPY db/package.json db/

# 화면(React) 빌드 — 결과물(apps/web/dist)만 다음 단계로 넘긴다
FROM base AS web
RUN pnpm install --frozen-lockfile --filter "@dental/web..."
# 화면은 PIN 규칙(pin-rules.ts, node 모듈 없음)만 가져다 쓴다 — 서버와 같은 파일
COPY packages/security/src packages/security/src
COPY apps/web apps/web
RUN pnpm --filter @dental/web build

# 운영용 의존성(개발 도구 제외). DB 도구(마이그레이션·역할 만들기·첫 원장 계정)도 운영 이미지에서 실행한다(install.sh·update.sh)
FROM base AS deps
RUN pnpm install --frozen-lockfile --prod --filter "@dental/api..." --filter "@dental/db..."

# 미리보기: 가짜 데이터 DB를 매번 새로 만들고(db:preview --reset) 서버를 켠다. 운영 서버에는 쓰지 않는다.
FROM base AS preview
RUN pnpm install --frozen-lockfile --filter "@dental/api..." --filter "@dental/db..."
COPY packages/engine/src packages/engine/src
COPY packages/shared/src packages/shared/src
COPY packages/security/src packages/security/src
COPY db/src db/src
COPY db/seed db/seed
COPY db/migrations db/migrations
COPY apps/api/src apps/api/src
COPY --from=web /app/apps/web/dist apps/web/dist
RUN mkdir -p /app/.preview-data && chown node:node /app/.preview-data
ENV HOST=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
CMD ["sh", "-c", "node db/src/preview.ts --reset && exec node apps/api/src/main.ts"]

# 운영 이미지(기본 단계). 판 번호는 꾸러미를 만들 때 넣는다(ops/release/build-bundle.sh)
FROM node:26.12.1-slim@sha256:36793bcbb160a6a16cede1e62b93f84e26b78a972a8a4c0b879c1c12f22761ec
ARG DENTAL_VERSION=dev
LABEL org.opencontainers.image.version=$DENTAL_VERSION
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DENTAL_VERSION=$DENTAL_VERSION
WORKDIR /app
COPY --from=deps /app ./
COPY db/src db/src
COPY db/migrations db/migrations
COPY apps/api/src apps/api/src
COPY packages/engine/src packages/engine/src
COPY packages/shared/src packages/shared/src
COPY packages/security/src packages/security/src
COPY --from=web /app/apps/web/dist apps/web/dist
USER node
EXPOSE 3000
# Node 26은 TypeScript 파일을 바로 실행한다(타입만 지우고 실행, 별도 빌드 없음).
CMD ["node", "apps/api/src/main.ts"]
