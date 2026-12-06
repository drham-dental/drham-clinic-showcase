// .env.example 을 복사해 .env 를 만들고, 빈 비밀번호 칸을 임의의 값으로 채운다(개발용).
// 이미 .env 가 있으면 덮어쓰지 않고, 새로 생긴 항목만 끝에 더한다.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const SECRET_KEYS = ['DB_PASSWORD', 'POSTGRES_PASSWORD'];
// 개발용 가짜 키: 운영에서는 서버가 거부한다(dev-fake- 접두사)
const DEV_FAKE_KEYS = ['PORTAL_INTROSPECT_TOKEN'];
// 더 이상 쓰지 않는 항목(있으면 .env 에서 지운다). PORTAL_SESSION_DIGEST_KEY: 세션 확인 A안으로 필요 없어짐(2026-10-24)
const OBSOLETE_KEYS = ['PORTAL_SESSION_DIGEST_KEY'];
// 예전 개발용 기본값이 그대로면 새 기본값으로 바꾼다(사람이 바꾼 값은 건드리지 않음)
const OLD_DEFAULTS = {
  // 가짜 포털 포트 3901 → 운영 포털 내부 리스너와 같은 8081(ADR 006 §7.1, 2026-10-24)
  PORTAL_INTROSPECT_URL: ['http://127.0.0.1:3901/internal/session/introspect', 'http://127.0.0.1:8081/internal/session/introspect'],
};
// 개발 PC 에서는 개발 도구를 켠다
const DEV_DEFAULTS = { DEV_TOOLS: 'true' };

function fill(text) {
  return text
    .split('\n')
    .map((line) => {
      const key = SECRET_KEYS.find((k) => line === `${k}=`);
      if (key) return `${key}=${randomBytes(18).toString('base64url')}`;
      const fake = DEV_FAKE_KEYS.find((k) => line === `${k}=`);
      if (fake) return `${fake}=dev-fake-${randomBytes(24).toString('base64url')}`;
      const def = Object.entries(DEV_DEFAULTS).find(([k]) => line.startsWith(`${k}=`));
      return def ? `${def[0]}=${def[1]}` : line;
    })
    .join('\n');
}

const example = readFileSync('.env.example', 'utf8');

if (!existsSync('.env')) {
  writeFileSync('.env', fill(example), { mode: 0o600 });
  console.log('.env 파일을 만들었습니다. 비밀번호 칸은 임의의 값으로 채웠습니다(이 PC 개발용).');
  process.exit(0);
}

const changed = [];
const lines = readFileSync('.env', 'utf8')
  .split('\n')
  .map((l) => {
    const [key] = l.split('=');
    const pair = OLD_DEFAULTS[key];
    if (pair && l === `${key}=${pair[0]}`) {
      changed.push(key);
      return `${key}=${pair[1]}`;
    }
    return l;
  });
const removed = lines.filter((l) => OBSOLETE_KEYS.includes(l.split('=')[0]));
const current = lines.filter((l) => !OBSOLETE_KEYS.includes(l.split('=')[0])).join('\n');
if (changed.length) console.log(`.env 의 예전 기본값을 새 값으로 바꿨습니다: ${changed.join(', ')}`);
if (removed.length) console.log(`.env 에서 더 이상 쓰지 않는 항목을 지웠습니다: ${removed.map((l) => l.split('=')[0]).join(', ')}`);
if (removed.length || changed.length) writeFileSync('.env', current, { mode: 0o600 });
const have = new Set(current.split('\n').map((l) => l.split('=')[0]));
const added = fill(example)
  .split('\n')
  .filter((l) => /^[A-Z_]+=/.test(l) && !have.has(l.split('=')[0]));
if (added.length) {
  writeFileSync('.env', `${current.replace(/\n?$/, '\n')}${added.join('\n')}\n`, { mode: 0o600 });
  console.log(`.env 에 새 항목을 더했습니다: ${added.map((l) => l.split('=')[0]).join(', ')}`);
} else if (!removed.length && !changed.length) {
  console.log('.env 파일이 이미 있고 빠진 항목도 없습니다. 그대로 둡니다.');
}
