// 미리보기 전용 도우미 (PRODUCTION 없이 켰을 때만 등록 — 운영 서버에는 이 경로 자체가 없다, P14).
//
// 원장님이 가짜 데이터 미리보기를 브라우저 하나로 둘러볼 수 있게:
// - 이 브라우저를 원장 PC·데스크 PC·출퇴근 태블릿·체어 PC 중 하나로 바로 등록(실제로는 일회용 등록 코드가 필요)
// - 가짜 QR 카드 목록(카메라 없이 '찍기' 흉내)
// - 원장 OTP 6자리 보기(인증 앱 없이 첫 설치 3단계를 끝까지 해 볼 수 있게)
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { randomToken, stepOf, tokenDigest, totpAt } from '@dental/security';
import { requireAuth, setDeviceCookie, type AppDeps } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { ApiError } from '../errors.ts';
import { placeLocationTaken } from '../services/devices.ts';
import { openTotp } from '../services/secrets.ts';
import { parse, z } from '../validate.ts';

export const PREVIEW_LOGINS = {
  owner: { loginId: 'admin', password: '12345', note: '첫 로그인 때 비밀번호 변경·OTP 등록·복구 코드 3단계' },
  desk: { loginId: 'desk1', password: 'Preview-desk-2026' },
  staffPin: '7319',
};

export function registerPreviewRoutes(app: FastifyInstance, deps: AppDeps, pendingOtp: () => Map<string, { secret: Buffer; expiresAt: number }>): void {
  const { db, config, clock } = deps;
  if (config.mode !== 'preview') return;

  app.get('/api/preview/info', async () => {
    const kind = await inTx(db, { role: null }, (trx) => trx.selectFrom('core.setting').select('value').where('key', '=', 'data_kind').executeTakeFirst());
    return { mode: 'preview', dataKind: kind?.value ?? null, logins: PREVIEW_LOGINS };
  });

  /** 이 브라우저를 미리보기 기기로 등록(가짜 데이터 전용) */
  app.post('/api/preview/enroll', async (req, reply) => {
    const body = parse(z.object({ purpose: z.enum(['kiosk', 'desk', 'owner', 'station', 'display']) }), req.body);
    const names = { owner: '원장실 PC(미리보기)', desk: '데스크 PC(미리보기)', kiosk: '출퇴근 태블릿(미리보기)', display: '대기실 TV(미리보기)' };
    const token = randomToken();
    const device = await inTx(db, { role: null }, async (trx) => {
      // 자리 위치는 겹칠 수 없다(0020): 체어 PC는 비어 있는 가장 앞 번호 '체어 N', 데스크·원장실은 비어 있을 때만
      // (가짜 시드가 이미 '데스크'·'원장실'을 쓰므로 보통은 위치 없이 등록 — 미리보기 화면 확인용)
      let location: string | null = null;
      if (body.purpose === 'station') {
        for (let n = 1; !location; n++) if (!(await placeLocationTaken(trx, `체어 ${n}`))) location = `체어 ${n}`;
      } else if (body.purpose === 'desk' || body.purpose === 'owner') {
        const place = body.purpose === 'desk' ? '데스크' : '원장실';
        if (!(await placeLocationTaken(trx, place))) location = place;
      }
      return trx
        .insertInto('core.device')
        .values({
          name: body.purpose === 'station' ? `${location} PC(미리보기)` : names[body.purpose as keyof typeof names],
          purpose: body.purpose,
          location,
          token_hash: tokenDigest(config.secrets.DEVICE_TOKEN_KEY, token),
        })
        .returning(['id', 'name', 'purpose', 'location'])
        .executeTakeFirstOrThrow();
    });
    setDeviceCookie(reply, token);
    return { device };
  });

  /** 가짜 QR 카드(시드의 'preview-fake-card-NN')와 그 주인 — 카메라 없이 찍어 보기 */
  app.get('/api/preview/cards', async () => {
    return inTx(db, { role: 'r_owner' }, async (trx) => {
      const cards = [];
      for (let i = 1; i <= 20; i++) {
        const token = `preview-fake-card-${String(i).padStart(2, '0')}`;
        const row = await trx
          .selectFrom('attendance.card as c')
          .innerJoin('core.staff as s', 's.id', 'c.staff_id')
          .select(['s.name'])
          .where('c.token_hash', '=', createHash('sha256').update(token).digest())
          .where('c.revoked_at', 'is', null)
          .executeTakeFirst();
        if (row) cards.push({ token, name: row.name });
      }
      return { cards };
    });
  });

  /** 원장 OTP 지금 6자리(등록 중이면 등록 중인 비밀, 아니면 등록된 비밀) */
  app.get('/api/preview/otp', async (req) => {
    const a = requireAuth(req, ['owner'], { allowSetup: true });
    const pending = pendingOtp().get(a.accountId);
    let secret = pending?.secret ?? null;
    if (!secret) {
      const acc = await inTx(db, { role: null }, (trx) => trx.selectFrom('core.account').select('totp_secret').where('id', '=', a.accountId).executeTakeFirst());
      if (acc?.totp_secret) secret = openTotp(config, acc.totp_secret);
    }
    if (!secret) throw new ApiError(404, 'no_otp', '아직 OTP를 등록하지 않았습니다.');
    const step = stepOf(clock().getTime());
    return { code: totpAt(secret, step), secondsLeft: 30 - Math.floor((clock().getTime() / 1000) % 30) };
  });

}
