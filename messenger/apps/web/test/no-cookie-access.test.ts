// 화면 코드는 쿠키를 읽지 않는다(포털 쿠키는 HttpOnly — 서버만 읽는다, 포털 규격 '추가 확정').
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.resolve(__dirname, '../src');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(path.join(dir, f)).isDirectory() ? files(path.join(dir, f)) : [path.join(dir, f)]));

describe('쿠키 접근 없음', () => {
  it.each(['document.cookie', 'cookieStore', 'dco_session', 'dco_device'])('화면 코드에 %s 가 없다', (word) => {
    const hits = files(src).filter((f) => /\.(ts|tsx)$/.test(f) && readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '').includes(word));
    expect(hits.map((f) => path.relative(src, f))).toEqual([]);
  });
});
