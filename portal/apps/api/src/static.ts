// 화면(apps/web 빌드 결과) 제공 + 보안 헤더 (ToDo 5.0).
// 외부 주소 요청 0건이 목표라 글꼴·아이콘까지 모두 이 폴더에서 나간다(CSP로 강제).
// /api 가 아닌 GET은 파일이 있으면 그 파일, 없으면 index.html(화면 안에서 경로 처리).
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/** 화면용 보안 헤더. 스크립트·글꼴·연결은 이 서버에서만, 카메라 화면(blob:)과 사진(data:)만 예외 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

export function registerStatic(app: FastifyInstance, webDir: string | null): void {
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    if (!req.url.startsWith('/api/')) {
      reply.header('content-security-policy', CSP);
      reply.header('x-frame-options', 'DENY');
      // 카메라는 이 화면에서만(출퇴근 QR·사진), 위치·마이크는 쓰지 않음
      reply.header('permissions-policy', 'camera=(self), microphone=(), geolocation=()');
    }
    return payload;
  });
  if (!webDir || !existsSync(join(webDir, 'index.html'))) return;
  const root = normalize(webDir);

  app.get('/*', async (req, reply) => {
    const path = decodeURIComponent(req.url.split('?')[0]!);
    if (path.startsWith('/api/')) return reply.status(404).send({ code: 'not_found', message: '없는 기능입니다.' });
    const full = normalize(join(root, path));
    if (!full.startsWith(root.endsWith(sep) ? root : root + sep)) return reply.status(400).send();
    const isFile = await stat(full).then((s) => s.isFile(), () => false);
    const file = isFile ? full : join(root, 'index.html');
    const ext = extname(file);
    // 빌드 파일은 이름에 지문이 있어 오래 보관, index.html은 매번 확인
    reply.header('cache-control', file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
    return reply.type(TYPES[ext] ?? 'application/octet-stream').send(await readFile(file));
  });
}
