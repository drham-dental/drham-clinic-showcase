// 서버 API 부르기. 쿠키(기기·세션)는 브라우저가 알아서 붙인다(같은 주소). 오류는 서버의 쉬운 한국어 메시지를 그대로 쓴다.
export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Listener = (e: ApiError) => void;
const listeners = new Set<Listener>();
/** 세션 만료·미등록 기기 같은 '어디서나 같은 처리'가 필요한 오류를 받는다(App이 등록) */
export function onApiError(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 응답 JSON의 모양은 부르는 쪽(useQuery<T>)이 정한다. 기본값만 any로 둔다.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const e = new ApiError(0, 'offline', '서버에 연결할 수 없습니다. 잠시 뒤 다시 시도하세요.');
    listeners.forEach((l) => l(e));
    throw e;
  }
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : null;
  if (!res.ok) {
    const e = new ApiError(res.status, data?.code ?? 'error', data?.message ?? '처리 중 문제가 생겼습니다.', data?.details);
    listeners.forEach((l) => l(e));
    throw e;
  }
  return data as T;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body: unknown = {}) => api<T>('POST', url, body);
export const put = <T = any>(url: string, body: unknown) => api<T>('PUT', url, body);
export const patch = <T = any>(url: string, body: unknown) => api<T>('PATCH', url, body);
export const del = <T = any>(url: string) => api<T>('DELETE', url);
/* eslint-enable @typescript-eslint/no-explicit-any */
