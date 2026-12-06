// 서버 시작점. `pnpm --filter @dental/api start`
import { ConfigError, loadConfig } from './config.ts';
import { createDb } from './db/index.ts';
import { startScheduler } from './scheduler.ts';
import { buildInternalServer } from './internal.ts';
import { buildLanPresenceServer, listenLanPresence } from './lan-presence-server.ts';
import { publishLanSchedule, purgeLanObservations } from './services/lanScheduleFile.ts';
import { queueStaffRosterPublish } from './services/staffRoster.ts';
import { buildServer } from './server.ts';

let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`[시작 거부] ${error.message}`);
    process.exit(1);
  }
  throw error;
}

const db = createDb(config.databaseUrl);
const clock = previewClock(config.mode);

/** Preview-only fixed clock (PREVIEW_CLOCK). Production always uses the real time. */
function previewClock(mode: string): () => Date {
  const raw = process.env.PREVIEW_CLOCK;
  if (mode !== 'preview' || !raw) return () => new Date();
  const fixed = new Date(raw);
  if (Number.isNaN(fixed.getTime())) {
    console.error(`[시작 거부] PREVIEW_CLOCK 값이 시각이 아닙니다: ${raw}`);
    process.exit(1);
  }
  console.log(`[미리보기] 시계를 고정했습니다: ${raw}`);
  return () => new Date(fixed.getTime());
}
const app = buildServer(config, { db, clock });
await app.listen({ host: config.host, port: config.port });
// 내부 전용 리스너(세션 확인, ADR 006 §7): compose가 바깥에 열지 않는 포트. Caddy도 /internal/*는 404
const internal = buildInternalServer(config, { db, clock });
await internal.listen({ host: config.internalHost, port: config.internalPort });
const presence = config.lanPresenceDir ? buildLanPresenceServer(db, config.lanPresenceTokenFile, config.logLevel) : null;
if (presence && config.lanPresenceDir) {
  publishLanSchedule(db, config.lanPresenceDir).catch((error: Error) => app.log.error({ err: error.message }, '자동 출석 일정 파일을 쓰지 못했습니다'));
  listenLanPresence(presence, config.lanPresenceDir).catch((error: Error) => app.log.error({ err: error.message }, '자동 출석 소켓을 열지 못했습니다'));
  purgeLanObservations(db).catch((error: Error) => app.log.error({ err: error.message }, '자동 출석 원본 확인을 지우지 못했습니다'));
}
if (!config.introspectClients) app.log.warn('내부 세션 확인 열쇠 파일이 없어 /internal/session/introspect는 503으로 답합니다(install.sh --keys-only).');

// 연차 자동 발생: 켜자마자 한 번 따라잡고(서버가 꺼져 있던 날 포함, S15), 이후 매일 00:10(서울)
// 공휴일: 켤 때 한 번. 이후에는 호스트가 받아 둔 파일이 바뀔 때 넣는다. 네트워크가 실패해도 기동은 그대로다.
const scheduler = startScheduler({ db, config, clock }, app.log);
scheduler.runNow().catch((error: Error) => app.log.error({ err: error.message }, '기동 시 연차 따라잡기 실패'));
// 보관·파기(Q29): 켤 때 한 번, 이후 00:10 연차 작업 뒤에 하루 한 번
scheduler.runRetention().catch((error: Error) => app.log.error({ err: error.message }, '기동 시 보관·파기 작업 실패'));
scheduler.runHolidays().catch((error: Error) => app.log.error({ err: error.message }, '기동 시 공휴일 갱신 실패'));
// 덴트웹 표시: 켜져 있을 때만. desired·휴진일은 사건이 날 때와 여기 한 번. history는 매일 새벽.
scheduler.publishDesired().catch((error: Error) => app.log.error({ err: error.message }, '기동 시 덴트웹 연차 표시 파일을 쓰지 못했습니다'));
scheduler.publishClosedDays().catch((error: Error) => app.log.error({ err: error.message }, '기동 시 덴트웹 휴진일 파일을 쓰지 못했습니다'));
scheduler.publishHistory().catch((error: Error) => app.log.error({ err: error.message }, '기동 시 덴트웹 연차 대조 파일을 쓰지 못했습니다'));
// 직원 명부 파일(기공장부가 읽음): 켤 때 한 번. 그 뒤는 직원 등록·수정·퇴사·자료 삭제 때만(타이머 없음). 실패는 로그만
void queueStaffRosterPublish({ db, config, clock }, app.log);

const shutdown = async () => {
  scheduler.stop();
  if (presence) await presence.close();
  await internal.close();
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log(
  config.mode === 'preview'
    ? `[미리보기] 가짜 데이터 전용 서버가 켜졌습니다: http://${config.host}:${config.port}/health`
    : `[운영] 서버가 켜졌습니다 (포트 ${config.port})`,
);
