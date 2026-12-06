// 서버 명령줄 도구. `pnpm --filter @dental/api cli <명령>`
//
//   enroll-code --purpose owner|desk|kiosk|station|display [--location '1번'] [--hours 24]  (station·desk는 --location 필수)
//       일회용 기기 등록 코드를 만든다. install.sh가 설치 직후 '원장 기기 1호' 설치 코드를 이걸로 출력한다(ToDo 4.4).
//   run-accrual [--as-of 2026-10-19]
//       연차 자동 발생 작업을 지금 한 번 실행(따라잡기). 서버가 매일 00:10·기동 시 자동으로 하므로 평소엔 필요 없음.
//   purge-photos
//       보관 기한이 지났거나 동의를 철회한 출퇴근 사진을 파기한다(DB 표시 + 파일 삭제). 호스트 작업이 매일 실행.
//       ops_writer 역할 접속 주소 OPS_DATABASE_URL이 필요(미리보기는 개발용 기본값).
import { parseArgs } from 'node:util';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { d } from '@dental/engine';
import { ConfigError, loadConfig } from './config.ts';
import { createDb, inTx } from './db/index.ts';
import { runAccrual } from './services/accrual.ts';
import { createEnrollmentCode, LOCATION_REQUIRED, LOCATION_REQUIRED_MESSAGE } from './services/devices.ts';
import { purgeDuePhotos } from './services/photos.ts';
import { todayOf } from './time.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { purpose: { type: 'string' }, location: { type: 'string' }, hours: { type: 'string' }, 'as-of': { type: 'string' } },
});

const command = positionals[0];
let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`[거부] ${error.message}`);
    process.exit(1);
  }
  throw error;
}

const db = createDb(config.databaseUrl);
try {
  if (command === 'enroll-code') {
    const purpose = values.purpose;
    if (purpose !== 'owner' && purpose !== 'desk' && purpose !== 'kiosk' && purpose !== 'station' && purpose !== 'display') throw new Error('--purpose owner|desk|kiosk|station|display 중 하나를 지정하세요.');
    if (LOCATION_REQUIRED.includes(purpose) && !values.location?.trim()) throw new Error(`${LOCATION_REQUIRED_MESSAGE} (--location '1번'처럼 — 체어는 메신저 체어 이름과 똑같이)`);
    const hours = values.hours ? Number(values.hours) : 24;
    if (!Number.isInteger(hours) || hours < 1 || hours > 72) throw new Error('--hours는 1~72 사이 정수입니다.');
    const { code, expiresAt } = await inTx(db, { role: 'r_owner' }, (trx) => createEnrollmentCode(trx, config, purpose, new Date(), hours, values.location?.trim() || null));
    console.log(`기기 등록 코드(${purpose}${values.location ? `, ${values.location}` : ''}): ${code}`);
    console.log(`유효 기한: ${expiresAt.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} — 한 번만 쓸 수 있습니다.`);
  } else if (command === 'run-accrual') {
    const asOf = values['as-of'] ? d(values['as-of']) : todayOf({ clock: () => new Date() });
    const r = await runAccrual(db, asOf, { logKey: config.secrets.SESSION_SECRET });
    console.log(`연차 발생 작업(${r.runFor}): 새 기록 ${r.inserted}건, 실패 직원 ${r.failedStaff}명 → ${r.ok ? '정상' : '확인 필요'}`);
    if (!r.ok) process.exitCode = 2;
  } else if (command === 'purge-photos') {
    const url =
      process.env.OPS_DATABASE_URL ??
      (config.mode === 'preview' ? config.databaseUrl.replace('app_login:dev-only-app-login', 'ops_writer:dev-only-ops-writer') : undefined);
    if (!url) throw new Error('OPS_DATABASE_URL(ops_writer 접속 주소)이 필요합니다.');
    const ops = new Kysely<object>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 1 }) }) });
    try {
      const r = await purgeDuePhotos(ops, config.dataDir);
      console.log(`출퇴근 사진 파기: 기한 만료 ${r.expired}장, 동의 철회 ${r.withdrawn}장${r.fileErrors ? `, 파일 삭제 실패 ${r.fileErrors}개(확인 필요)` : ''}`);
      if (r.fileErrors) process.exitCode = 2;
    } finally {
      await ops.destroy();
    }
  } else {
    console.log('사용법: cli enroll-code --purpose owner|desk|kiosk|station|display [--location 위치] | run-accrual [--as-of YYYY-MM-DD] | purge-photos');
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`[실패] ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
