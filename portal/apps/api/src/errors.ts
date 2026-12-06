// API 오류: 화면에 그대로 보여 줄 수 있는 쉬운 한국어 메시지와 기계용 코드.
export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (what = '대상') => new ApiError(404, 'not_found', `${what}을(를) 찾을 수 없습니다.`);
export const forbidden = (msg = '이 기능을 쓸 권한이 없습니다.') => new ApiError(403, 'forbidden', msg);
export const badRequest = (msg: string, details?: unknown) => new ApiError(400, 'invalid_input', msg, details);
export const tooMany = () => new ApiError(429, 'too_many_attempts', '시도가 너무 많습니다. 잠시 뒤 다시 해 주세요.');
export const conflict = (code: string, msg: string, details?: unknown) => new ApiError(409, code, msg, details);

/** PostgreSQL 오류 → API 오류. DB 트리거·제약이 낸 한국어 메시지는 그대로 쓴다. */
export function fromDbError(err: unknown): ApiError | null {
  const e = err as { code?: string; message?: string; constraint?: string };
  if (!e || typeof e.code !== 'string' || e.code.length !== 5) return null;
  const korean = typeof e.message === 'string' && /[가-힣]/.test(e.message);
  switch (e.code) {
    case '23514': // check_violation
    case 'P0001':
      return new ApiError(409, 'rule_violation', korean ? e.message! : '규칙에 맞지 않는 값입니다.', { constraint: e.constraint });
    case '23505':
      if (e.constraint === 'device_place_location_unique') {
        return new ApiError(409, 'location_taken', '이미 다른 기기가 쓰는 자리(위치)입니다. 다른 이름을 적거나, 그 기기를 먼저 해제하세요.', { constraint: e.constraint });
      }
      return new ApiError(409, 'duplicate', '이미 같은 기록이 있습니다.', { constraint: e.constraint });
    case '23P01':
      return new ApiError(409, 'overlap', '기간이 다른 기록과 겹칩니다.', { constraint: e.constraint });
    case '23503':
      return new ApiError(409, 'reference', '연결된 기록이 없거나 맞지 않습니다.');
    case '42501':
      return new ApiError(403, 'forbidden', korean ? e.message! : '이 기능을 쓸 권한이 없습니다.');
    case '22P02':
    case '22007':
    case '22008':
      return new ApiError(400, 'invalid_input', '입력값 형식이 올바르지 않습니다.');
    default:
      return null;
  }
}
