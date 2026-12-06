// 덴트웹(같은 클리닉 서버) → 메신저 원장 전용 보고·명단.
//
// ToDo M5b 의 POST /internal/v1/notices (title 40자·body 300자·호출자가 target·link 를 고름)는 문서일 뿐
// 이 저장소에 구현되어 있지 않다. 그 한도로는 미내원·리콜 명단이 잘리므로 쓰지 않는다.
// 받는 사람·링크는 서버가 정한다. 호출자가 고른 값은 거부한다.
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const DENTWEB_SOURCE = 'dentweb';
/** Caddy 가 바깥에서 404 로 막는 접두사 아래. 컨테이너 망에서는 messenger:3000 으로 직접 호출한다. */
export const DENTWEB_INGRESS_PATH = '/messenger/api/internal/dentweb/reports';
export const DENTWEB_READ_PATH = '/messenger/api/dentweb/reports';

export const DENTWEB_KINDS = ['daily', 'weekly', 'monthly', 'lab', 'missed_visit', 'recall'] as const;
export type DentwebKind = (typeof DENTWEB_KINDS)[number];

/** 글자 수(이모지·한글 한 글자). 바이트가 아니다. */
export const DENTWEB_TEXT_MAX = 20_000;
/** JSON 본문 상한. 한글 2만 자(UTF-8)와 여유를 담는다. */
export const DENTWEB_BODY_LIMIT = 96 * 1024;
/** 원장 화면 최근 목록. 더 오래된 행은 중복 방지용으로만 남는다. */
export const DENTWEB_LIST_LIMIT = 40;
/** 기본 분당 수신. 실패·같은 번호 재시도도 센다. 프로세스가 다시 켜지면 초기화된다. */
export const DENTWEB_RATE_LIMIT = 30;
export const DENTWEB_RATE_WINDOW_MS = 60_000;

/** 표의 body(300자)·Windows 알림에 넣는 문장. 이름·전화·명단이 없다. */
export const DENTWEB_SAFE_BODY = '원장 화면에서 확인';

export const DENTWEB_TITLES: Record<DentwebKind, string> = {
  daily: '덴트웹 일일 요약',
  weekly: '덴트웹 주간 요약',
  monthly: '덴트웹 월간 요약',
  lab: '덴트웹 기공 요약',
  missed_visit: '덴트웹 미내원 명단',
  recall: '덴트웹 리콜 명단',
};

const EXTERNAL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

const payloadSchema = z
  .object({
    kind: z.enum(['daily', 'weekly', 'monthly', 'lab', 'missed_visit', 'missed-visit', 'recall']),
    external_id: z.string(),
    text: z.string(),
    recipients: z.array(z.string()).optional(),
  })
  .strict();

export type DentwebInput = { kind: DentwebKind; externalId: string; text: string };

export type DentwebReport = {
  id: string;
  kind: DentwebKind;
  externalId: string;
  title: string;
  text: string;
  link: string;
  createdAt: string;
};

/** 소켓·알림에 실리는 값. text 가 없다. */
export type DentwebNotice = {
  type: 'dentweb.report';
  id: string;
  kind: DentwebKind;
  title: string;
  link: string;
};

export function chars(s: string): number {
  return Array.from(s).length;
}

export function textSha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Authorization 값과 설정 토큰을 비교한다. 길이가 달라도 같은 시간이 걸리게 해시를 비교한다. */
export function bearerMatches(header: string | undefined, secret: string): boolean {
  const m = /^Bearer ([!-~]{1,512})$/.exec(header ?? '');
  const got = createHash('sha256').update(m?.[1] ?? '').digest();
  const exp = createHash('sha256').update(secret).digest();
  return timingSafeEqual(got, exp) && m !== null;
}

/** 주소에 토큰을 붙이면 거부한다(로그·프록시 기록에 남지 않게). */
export function tokenInQuery(url: string): boolean {
  const q = url.split('?')[1] ?? '';
  return /(?:^|&)(?:token|access_token|bearer)=/i.test(q);
}

/**
 * 호출자 JSON → 저장할 입력.
 * recipients 를 생략하면 원장. 원장이 아닌 대상이 하나라도 있으면 reject.
 * link·target 등 모르는 칸은 거절한다(조용히 무시하지 않음).
 */
export function parseDentwebPayload(body: unknown): { ok: true; input: DentwebInput } | { ok: false; status: 400 | 403 | 413; error: string; message: string } {
  const parsed = payloadSchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: 'bad_request', message: '요청 모양이 맞지 않습니다.' };
  const b = parsed.data;
  if (b.recipients !== undefined && !(b.recipients.length === 1 && b.recipients[0] === 'owner')) {
    return { ok: false, status: 403, error: 'recipient_not_owner', message: '받는 사람은 원장만 가능합니다.' };
  }
  const externalId = b.external_id.trim();
  if (!EXTERNAL_ID.test(externalId)) return { ok: false, status: 400, error: 'bad_request', message: 'external_id 형식이 맞지 않습니다.' };
  const text = b.text.trim();
  if (!text) return { ok: false, status: 400, error: 'bad_request', message: '내용을 적어 주세요.' };
  if (chars(text) > DENTWEB_TEXT_MAX) return { ok: false, status: 413, error: 'payload_too_large', message: '내용이 너무 깁니다.' };
  const kind: DentwebKind = b.kind === 'missed-visit' ? 'missed_visit' : b.kind;
  return { ok: true, input: { kind, externalId, text } };
}

/** 서버가 만드는 보고서 주소. 호출자가 준 주소는 쓰지 않는다. */
export function reportLink(kind: DentwebKind, externalId: string): string {
  const link = `/reports/?${new URLSearchParams({ kind, id: externalId }).toString()}`;
  if (!isSafeReportLink(link)) throw new Error('dentweb_link');
  return link;
}

export function isSafeReportLink(link: string): boolean {
  if (!link.startsWith('/reports/?')) return false;
  if (link.includes('\\') || link.includes('//') || link.includes('://')) return false;
  try {
    const u = new URL(link, 'http://messenger.internal');
    if (u.pathname !== '/reports/') return false;
    const kind = u.searchParams.get('kind');
    const id = u.searchParams.get('id');
    if (!kind || !(DENTWEB_KINDS as readonly string[]).includes(kind)) return false;
    if (!id || !EXTERNAL_ID.test(id)) return false;
    return true;
  } catch {
    return false;
  }
}

export function toNotice(report: DentwebReport): DentwebNotice {
  return { type: 'dentweb.report', id: report.id, kind: report.kind, title: report.title, link: report.link };
}

export function isDentwebKind(v: string): v is DentwebKind {
  return (DENTWEB_KINDS as readonly string[]).includes(v);
}
