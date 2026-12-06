// 서버 기능 둘러보기(미리보기 전용). `pnpm try:api`
//
// 미리보기 장부(dental_preview, 가짜 데이터)에 연결한 서버를 이 프로그램 안에서 켜고, 화면 대신
// 실제 요청을 보내 결과를 한국어로 보여 준다. 원장 비밀번호 등 장부 내용은 바꾸지 않는다(기기 등록·로그인 기록만 남음).
import { tokenDigest } from '@dental/security';
import { loadConfig } from '../src/config.ts';
import { createDb, inTx } from '../src/db/index.ts';
import { buildServer } from '../src/server.ts';
import { createEnrollmentCode } from '../src/services/devices.ts';

const config = loadConfig(process.env);
if (config.mode !== 'preview') {
  console.error('[거부] 둘러보기는 미리보기 모드에서만 실행합니다.');
  process.exit(1);
}
const db = createDb(config.databaseUrl);
const app = buildServer(config, { db, logStream: { write: () => true } as unknown as NodeJS.WritableStream });
await app.ready();

let step = 0;
async function call(label: string, method: string, url: string, opts: { cookie?: string; body?: unknown } = {}) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    headers: opts.cookie ? { cookie: opts.cookie } : {},
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  const body = String(res.headers['content-type'] ?? '').includes('json') ? res.json() : null;
  const ok = res.statusCode < 400;
  console.log(`\n${++step}. ${label}\n   → ${ok ? '성공' : '거부'} (${res.statusCode})${body?.message ? ` "${body.message}"` : ''}`);
  const cookies = ([] as string[]).concat((res.headers['set-cookie'] as string[] | string | undefined) ?? []).map((c) => c.split(';')[0]!);
  return { status: res.statusCode, body, cookies };
}

try {
  const health = await call('서버 상태 확인(/health)', 'GET', '/health');
  console.log(`   모드: ${health.body.mode}, 데이터: ${health.body.data} (가짜 데이터 전용)`);

  await call('등록하지 않은 기기로 접속(P1)', 'GET', '/api/staff');

  const { code } = await inTx(db, { role: 'r_owner' }, (trx) => createEnrollmentCode(trx, config, 'owner', new Date(), 1));
  console.log(`\n   (설치 코드 대신 쓸 일회용 등록 코드를 만들었습니다: ${code})`);
  const enroll = await call('등록 코드로 원장 PC 등록(ToDo 4.4)', 'POST', '/api/device/enroll', { body: { code, name: '둘러보기 원장 PC' } });
  const ownerDevice = enroll.cookies[0]!;
  await call('같은 코드를 한 번 더 사용(O4)', 'POST', '/api/device/enroll', { body: { code, name: '두 번째' } });

  const admin = await call('설치 직후 계정 admin / 12345 로그인', 'POST', '/api/auth/login', { cookie: ownerDevice, body: { loginId: 'admin', password: '12345' } });
  if (admin.status === 200) {
    const ck = `${ownerDevice}; ${admin.cookies[0]}`;
    await call('보안 설정 3단계를 건너뛰고 직원 목록 보기(O3)', 'GET', '/api/staff', { cookie: ck });
  } else {
    console.log('   (이 미리보기 장부는 이미 첫 설치를 마쳐 12345로 로그인되지 않습니다 — 정상)');
  }

  // 출퇴근 태블릿: 둘러보기용으로 기기를 바로 등록(실제로는 등록 코드 사용)
  const token = `try-kiosk-${Date.now()}`;
  await inTx(db, { role: null }, (trx) =>
    trx.insertInto('core.device').values({ name: '둘러보기 출퇴근 태블릿', purpose: 'kiosk', token_hash: tokenDigest(config.secrets.DEVICE_TOKEN_KEY, token) }).execute(),
  );
  const kiosk = `dco_device=${token}`;
  const board = await call('출퇴근 태블릿 첫 화면(직원 타일)', 'GET', '/api/kiosk/board', { cookie: kiosk });
  console.log(`   ${board.body.clinicName} · 직원 ${board.body.staff.length}명: ${board.body.staff.map((s: { name: string }) => s.name).join(', ')}`);

  const scan = await call('QR 카드 스캔(가짜 카드 1번)', 'POST', '/api/kiosk/scan', { cookie: kiosk, body: { token: 'preview-fake-card-01' } });
  if (scan.body?.name) console.log(`   ${scan.body.name}: ${scan.body.message} (${scan.body.direction === 'in' ? '출근' : scan.body.direction === 'out' ? '퇴근' : scan.body.result})`);

  const first = board.body.staff[0];
  const wrong = await call(`${first.name}: 틀린 PIN으로 로그인`, 'POST', '/api/auth/staff', { cookie: kiosk, body: { staffId: first.staffId, pin: '0000' } });
  void wrong;
  const login = await call(`${first.name}: 미리보기 PIN(7319)으로 로그인`, 'POST', '/api/auth/staff', { cookie: kiosk, body: { staffId: first.staffId, pin: '7319' } });
  if (login.status === 200) {
    const ck = `${kiosk}; ${login.cookies[0]}`;
    const me = await call('내 연차 보기', 'GET', '/api/leave/me', { cookie: ck });
    const l = me.body.leave;
    if (l.leaveStatus === 'active') console.log(`   잔여 ${l.remaining.text} · 승인 대기 ${l.pending.text} · 신청 가능 ${l.available.text}`);
    else console.log(`   ${l.message}`);
    const week = await call('이번 주 근무시간', 'GET', '/api/attendance/week', { cookie: ck });
    const h = Math.round((week.body.totalNetMinutes / 60) * 10) / 10;
    console.log(`   ${week.body.weekStart} ~ ${week.body.weekEnd}: 실근로 ${h}시간, 경고 ${week.body.warnings.length}건`);
    await call('다른 직원의 연차 보기 시도(P8)', 'GET', `/api/leave/staff/${board.body.staff[1].staffId}`, { cookie: ck });
    await call('로그아웃', 'POST', '/api/auth/logout', { cookie: ck, body: {} });
  }
  console.log('\n[끝] 위 결과가 모두 예상대로면 서버 기능이 정상입니다. 화면은 ToDo 5장에서 만듭니다.');
} finally {
  await app.close();
  await db.destroy();
}
