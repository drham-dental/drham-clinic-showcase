import { readFileSync } from 'node:fs';

// src/ 와 dist/ 모두 apps/server/package.json 바로 아래 폴더다.
export const VERSION: string = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
