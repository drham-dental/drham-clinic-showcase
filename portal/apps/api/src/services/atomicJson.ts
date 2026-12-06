// 호스트 프로그램이 읽는 JSON 파일을 원자적으로 갈아 끼운다(덴트웹 연차 표시·직원 명부 파일이 같이 쓴다).
// 같은 폴더의 임시 파일에 쓰고 fsync → rename. 읽는 쪽은 옛 파일 아니면 새 파일만 본다(반쯤 쓴 파일 없음).
// generated_at만 다르고 나머지가 같으면 쓰지 않는다(파일 시각·권한·그룹이 그대로라 읽는 쪽이 깨어나지 않는다).
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** generated_at을 뺀 나머지. 키 순서는 무시하고, 배열 순서는 그대로 둔다. 객체가 아니면 null */
export function canonicalWithoutStamp(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const copy = { ...(body as Record<string, unknown>) };
  delete copy.generated_at;
  return JSON.stringify(canonicalize(copy));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) out[key] = canonicalize(obj[key]);
  return out;
}

/** 이미 있는 파일과 generated_at 말고는 같으면 true. 파일 없음·읽기 실패·JSON 아님은 false(다시 쓴다) */
export async function unchangedApartFromStamp(dest: string, body: unknown): Promise<boolean> {
  const next = canonicalWithoutStamp(body);
  if (next === null) return false;
  try {
    return canonicalWithoutStamp(JSON.parse(await readFile(dest, 'utf8'))) === next;
  } catch {
    return false;
  }
}

/**
 * dir/name 을 원자적으로 갈아 끼운다. UTF-8 JSON + 줄바꿈 하나, 모드 0640.
 * 그룹은 폴더(setgid)가 정한다. 실패하면 임시 파일을 지우고 던진다(원래 파일은 그대로).
 */
export async function writeJsonAtomic(dir: string, name: string, body: unknown): Promise<void> {
  await mkdir(dir, { recursive: true });
  const dest = join(dir, name);
  const tmp = join(dir, `.${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const fh = await open(tmp, 'w', 0o640);
  try {
    await fh.writeFile(`${JSON.stringify(body)}\n`);
    await fh.sync();
    await fh.chmod(0o640);
  } catch (error) {
    await fh.close().catch(() => undefined);
    await rm(tmp, { force: true });
    throw error;
  }
  await fh.close();
  try {
    await rename(tmp, dest);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}
