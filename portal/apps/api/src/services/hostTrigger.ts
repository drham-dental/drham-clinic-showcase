// 호스트 systemd 경로 단위를 깨우는 파일. 포털은 명령이나 '화면을 열었다'만 적고, 스크립트는 호스트가 돌린다.
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const PREFIX = /^[a-z][a-z0-9-]{0,16}$/;

/** 폴더에 빈 파일을 하나 만든다. 폴더가 없거나 접두가 이상하면 false. 요청 자체는 실패로 만들지 않는다. */
export async function writeTriggerFile(dir: string | null, prefix: string): Promise<boolean> {
  if (!dir || !PREFIX.test(prefix)) return false;
  const name = `${prefix}-${randomBytes(8).toString('hex')}`;
  try {
    await writeFile(join(dir, name), '', { flag: 'wx', mode: 0o644 });
    return true;
  } catch {
    return false;
  }
}
