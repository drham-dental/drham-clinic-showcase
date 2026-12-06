// npm run dev:session -- <장면>  — [개발 전용] '포털에 로그인한 상태'를 가짜 포털(fake-portal.ts)에 등록한다.
// 포털 로그인 화면·세션 확인 API 가 없는 개발 PC에서 메신저의 세션 확인을 시험하기 위한 도구다. 운영에는 쓰지 않는다.
// - 개발 DB에서 가짜 기기·계정 id·이름과 포털 무조작 시간만 읽고, 기록은 .dev/fake-portal-sessions.json 에 쓴다(DB에 쓰지 않음).
// - 기기마다 기기 토큰(dco_device) 하나, 장면마다 세션 토큰(dco_session) 하나. 둘 다 포털 randomToken 모양(32바이트 base64url).
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { adminClientConfig, DevDbError, type DevDbEnv, readDevDbEnv, runMain } from './dev-env.js';
import { FAKE_SESSION_SCENARIOS, type FakeSessionScenario } from './fake-data.js';
import { DEFAULT_SESSIONS_FILE, type FakePortalFile, type FakeSessionRecord, readFakePortalFile } from './fake-portal.js';

export type FakeSession = { token: string | null; deviceToken: string; record: FakeSessionRecord | null };

const newToken = () => randomBytes(32).toString('base64url');

function writeFile(file: string, data: FakePortalFile) {
  mkdirSync(path.dirname(file), { recursive: true });
  // 개발용 가짜 토큰만 들어 있다. 가짜 포털 컨테이너(node 사용자)가 읽을 수 있게 644
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o644 });
}

/**
 * 장면대로 가짜 세션을 만들어 파일에 더한다. 기기 토큰은 기기마다 한 번 만들어 계속 쓴다.
 * issuedSecondsAgo 로 '오래전에 만든 세션'도 만든다.
 */
export async function createFakeSession(
  e: DevDbEnv,
  scenario: FakeSessionScenario,
  opts: { issuedSecondsAgo?: number; sessionsFile?: string } = {},
): Promise<FakeSession> {
  const file = opts.sessionsFile ?? DEFAULT_SESSIONS_FILE;
  const data = readFakePortalFile(file);
  const db = new pg.Client(adminClientConfig(e));
  await db.connect();
  try {
    const kind = await db.query(`SELECT value #>> '{}' AS v FROM core.setting WHERE key = 'data_kind'`);
    if (kind.rows[0]?.v !== 'fake') throw new DevDbError('가짜 데이터가 없는 DB입니다. 먼저 npm run seed:fake 를 실행하세요.');

    const dev = await db.query<{ id: string; purpose: string; location: string | null; revoked: boolean }>(
      `SELECT id, purpose, location, revoked_at IS NOT NULL AS revoked FROM core.device WHERE name = $1`,
      [scenario.device],
    );
    const d = dev.rows[0];
    if (!d) throw new DevDbError(`가짜 기기(${scenario.device})가 없습니다. npm run db:dev:reset → seed:fake`);
    let deviceToken = Object.entries(data.devices).find(([, v]) => v.device_id === d.id)?.[0];
    if (!deviceToken) deviceToken = newToken();
    data.devices[deviceToken] = { device_id: d.id, device_purpose: d.purpose, location: d.location, revoked: d.revoked, name: scenario.device };

    let token: string | null = null;
    let record: FakeSessionRecord | null = null;
    // 사람 로그인: 직원 이름 + 계정 종류, 또는 직원 기록 없는 원장 계정(staff 없이 role:'owner' — 포털은 이름을 null 로 준다)
    if (scenario.role && (scenario.staff || scenario.role === 'owner')) {
      const acc = await db.query<{ account_id: string; staff_id: string | null; name: string | null; staff_status: string; locked: boolean; setup_done: boolean }>(
        `SELECT a.id AS account_id, a.staff_id, s.name, coalesce(s.status, 'active') AS staff_status,
                (a.locked_at IS NOT NULL OR a.disabled_at IS NOT NULL) AS locked,
                (a.role <> 'owner' OR a.setup_completed_at IS NOT NULL) AS setup_done
           FROM core.account a LEFT JOIN core.staff s ON s.id = a.staff_id
          WHERE a.role = $2 AND (CASE WHEN $1::text IS NULL THEN a.staff_id IS NULL ELSE s.name = $1 END)`,
        [scenario.staff ?? null, scenario.role],
      );
      const a = acc.rows[0];
      if (!a) throw new DevDbError(`가짜 계정(${scenario.staff ?? '직원 기록 없는 원장'}, ${scenario.role})이 없습니다. npm run db:dev:reset → seed:fake`);
      const idle = await db.query<{ v: number }>(
        // 포털 0019 규칙: 기기 종류별 값, 칸이 없으면 kiosk·station·display 60초, 나머지 0(= 무조작 자동 로그아웃 없음)
        `SELECT coalesce((value ->> $1)::int, CASE WHEN $1 IN ('kiosk', 'station', 'display') THEN 60 ELSE 0 END) AS v
           FROM core.setting WHERE key = 'auto_logout_seconds'`,
        [d.purpose],
      );
      // 포털이 받아 주지 않을 세션은 '끝남' 표시(포털의 판단을 흉내만 낸다)
      const ended = a.staff_status !== 'active' ? '퇴사' : a.locked ? '계정 잠김' : !a.setup_done ? '첫 설치 전' : undefined;
      token = newToken();
      record = {
        account_id: a.account_id,
        staff_id: a.staff_id,
        name: a.name,
        role: scenario.role,
        device_id: d.id,
        device_token: deviceToken,
        is_portal_admin: scenario.role === 'owner' && !ended,
        issued_at: new Date(Date.now() - (opts.issuedSecondsAgo ?? 0) * 1000).toISOString(),
        idle_seconds: idle.rows[0]?.v ?? (['kiosk', 'station', 'display'].includes(d.purpose) ? 60 : 0),
        ...(ended ? { ended } : {}),
        note: scenario.note,
      };
      data.sessions[token] = record;
    }
    writeFile(file, data);
    return { token, deviceToken, record };
  } finally {
    await db.end();
  }
}

/** 가짜 세션·기기를 모두 지운다 */
export function clearFakeSessions(file = DEFAULT_SESSIONS_FILE) {
  writeFile(file, { sessions: {}, devices: {} });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMain(async () => {
    const name = process.argv[2] ?? '';
    if (name === 'clear') {
      clearFakeSessions();
      console.log('가짜 세션·기기 쿠키 기록을 모두 지웠습니다.');
      return;
    }
    const scenario = FAKE_SESSION_SCENARIOS[name];
    if (!scenario) {
      const list = Object.entries(FAKE_SESSION_SCENARIOS).map(([k, v]) => `  ${k.padEnd(14)} ${v.note}`).join('\n');
      throw new DevDbError(`장면 이름을 붙여 주세요. 예) npm run dev:session -- desk\n${list}\n  clear          모두 지우기`);
    }
    const s = await createFakeSession(readDevDbEnv(), scenario);
    const q = `device=${s.deviceToken}${s.token ? `&token=${s.token}` : ''}`;
    const p = `/messenger/dev/session?${q}`;
    console.log(`가짜 포털 상태를 만들었습니다: ${scenario.note}`);
    console.log(`  개발 모드(npm run dev):  http://localhost:5173${p}`);
    console.log(`  Docker(npm run docker:up): https://localhost:8443${p}`);
    if (s.record?.idle_seconds) {
      console.log(`이 개인 로그인은 포털 규칙대로 ${s.record.idle_seconds}초 동안 사람 조작(화면 열기·'다시 확인')이 없으면 끝납니다(체어·진료실 PC는 공용 상태로 돌아감).`);
    } else if (s.record) {
      console.log('이 개인 로그인은 무조작 자동 로그아웃이 없습니다(포털 기본 0). 최대 12시간 뒤 끝납니다.');
    }
  });
}
