// A안 지킴이: 메신저 서버 코드는 토큰 해시를 계산하지 않고, DB의 세션 확인 함수도 부르지 않는다.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(path.join(dir, f)).isDirectory() ? files(path.join(dir, f)) : [path.join(dir, f)]));

describe('세션 확인 A안', () => {
  const code = files(src)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => [path.relative(src, f), readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '')] as const);

  it.each(['core.messenger_session', 'core.is_portal_admin', 'createHmac', 'SESSION_SECRET', 'DIGEST_KEY'])('서버 코드에 %s 가 없다', (word) => {
    expect(code.filter(([, c]) => c.includes(word)).map(([f]) => f)).toEqual([]);
  });
});
