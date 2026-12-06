// 입력 검증(Zod). 틀리면 400과 쉬운 한국어 안내.
import { z } from 'zod';
import { PIN_PATTERN } from '@dental/security';
import { badRequest } from './errors.ts';

export { z };

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const fields = r.error.issues.map((i) => i.path.join('.') || '(전체)');
    throw badRequest(`입력값이 올바르지 않습니다: ${[...new Set(fields)].join(', ')}`, { fields });
  }
  return r.data;
}

/** 'YYYY-MM-DD' 형식이고 달력에 있는 날짜(2월 31일 등 거부) */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')
  .refine((s) => {
    const t = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s;
  }, '없는 날짜');
export const uuid = z.string().uuid();
/** 로그인·확인 때 받는 PIN: 숫자 4·6자리 또는 영문+숫자 6~12자(규칙은 @dental/security pin-rules 한 곳) */
export const pin = z.string().regex(PIN_PATTERN);
