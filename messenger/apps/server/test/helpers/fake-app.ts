// 테스트용 앱: 포털 대신 가짜 세션 확인기를 넣는다. 토큰·이름·id 는 모두 가짜.
import { buildApp } from '../../src/app.js';
import type { DentwebDeps } from '../../src/routes/dentweb.js';
import type { PortalSession, SessionVerifier, VerifyInput, VerifyResult } from '../../src/auth/session-verifier.js';

const later = (min: number) => new Date(Date.now() + min * 60_000);
const base: PortalSession = {
  accountId: 'acc', staffId: null, name: null, role: 'staff', deviceId: 'dev', devicePurpose: 'station', location: null,
  expiresAt: later(600), idleExpiresAt: later(5), isPortalAdmin: false,
};

export const DEVICE = {
  desk: 'deviceDesk0000000000',
  owner: 'deviceOwner000000000',
  chair3: 'deviceChair300000000',
  chair1: 'deviceChair100000000',
  kiosk: 'deviceKiosk000000000',
  tv: 'deviceTv000000000000',
} as const;

/** 세션 토큰 → [묶인 기기 토큰, 세션] */
export const FAKE_SESSIONS: Record<string, [string, PortalSession]> = {
  tokenDeskA0000000000: [DEVICE.desk, { ...base, role: 'desk', staffId: 'staff-desk-a', name: '직원 A', devicePurpose: 'desk' }],
  tokenOwner0000000000: [DEVICE.owner, { ...base, role: 'owner', staffId: null, name: null, devicePurpose: 'owner', location: '원장실', isPortalAdmin: true }],
  tokenChair3000000000: [DEVICE.chair3, { ...base, role: 'staff', staffId: 'staff-chair-a', name: '진료 스탭 A', devicePurpose: 'station', location: '체어 3' }],
  tokenKiosk0000000000: [DEVICE.kiosk, { ...base, role: 'staff', staffId: 'staff-chair-a', name: '진료 스탭 A', devicePurpose: 'kiosk' }],
};

/** 공용 기기(기기만으로 통과): 체어 3 PC(station)·대기실 TV(display) */
const SHARED: Record<string, VerifyResult> = {
  [DEVICE.chair3]: { kind: 'device', device: { deviceId: 'dev-chair3', devicePurpose: 'station', location: '체어 3' } },
  [DEVICE.chair1]: { kind: 'device', device: { deviceId: 'dev-chair1', devicePurpose: 'station', location: '1번' } },
  [DEVICE.tv]: { kind: 'device', device: { deviceId: 'dev-tv', devicePurpose: 'display', location: '대기실' } },
};

/** 포털 판정 순서(ADR 006 §7.1)를 흉내 낸 가짜 확인기: 사람 우선 → 끝난 세션이면 공용 기기 폴백 → 그 밖 inactive */
export function fakeVerifier(opts: { fail?: Error } = {}): SessionVerifier & { calls: VerifyInput[] } {
  const calls: VerifyInput[] = [];
  return {
    calls,
    async verify(input): Promise<VerifyResult> {
      calls.push(input);
      if (opts.fail) throw opts.fail;
      const shared = SHARED[input.deviceToken] ?? { kind: 'inactive' };
      if (input.token === null) return shared;
      const hit = FAKE_SESSIONS[input.token];
      if (hit && hit[0] !== input.deviceToken) return { kind: 'inactive' }; // 다른 기기의 세션
      if (!hit) return shared; // 끝난·모르는 세션 → 공용 기기면 공용 상태
      return { kind: 'person', session: hit[1] };
    },
  };
}

export const FAKE_QUEUE = [
  { masked_name: '김○수', status: 'waiting' as const, department: '보존과', sort_order: 1, reception_no: null },
];

export async function makeApp(
  opts: { checkDb?: () => Promise<void>; webDistDir?: string; devTools?: boolean; verifier?: SessionVerifier; logStream?: NodeJS.WritableStream; dentweb?: DentwebDeps } = {},
) {
  return buildApp({
    ...(opts.logStream ? { logStream: opts.logStream } : {}),
    ...(opts.dentweb ? { dentweb: opts.dentweb } : {}),
    config: {
      env: 'test',
      logLevel: opts.logStream ? 'trace' : 'silent',
      webDistDir: opts.webDistDir ?? '/nonexistent-web-dist',
      devTools: opts.devTools ?? false,
      session: { loginUrl: '/' },
    },
    checkDb: opts.checkDb ?? (async () => {}),
    verifier: opts.verifier ?? fakeVerifier(),
    readDisplayQueue: async () => FAKE_QUEUE,
  });
}

/** 기기 쿠키(+세션 쿠키) 머리글 */
export const cookie = (session: string | null, device: string | null = session ? (FAKE_SESSIONS[session]?.[0] ?? null) : null) => ({
  cookie: ['other=1', device ? `dco_device=${device}` : null, session ? `dco_session=${session}` : null].filter(Boolean).join('; '),
});
