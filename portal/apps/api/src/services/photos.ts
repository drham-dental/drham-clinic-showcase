// 출퇴근 사진 파일 보관 (서버 내부 폴더 photos/, 외부 전송 없음).
// DB에는 파일 위치(photos/…)와 지문(SHA-256)만 둔다. 사진은 클라우드·NAS 백업 모두 제외(ops.backup_scope, 0009) — 서버 디스크에만 30일.
import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import type { ImageInfo } from './image.ts';

const REF = /^photos\/[a-z0-9/_.-]+$/;

/** 사진 위치(photos/…) → 실제 파일 경로. 폴더 밖을 가리키면 거부 */
export function photoPath(dataDir: string, storageRef: string): string {
  if (!REF.test(storageRef) || storageRef.includes('..')) throw new Error('사진 위치 형식이 올바르지 않습니다.');
  const root = resolve(dataDir);
  const full = resolve(root, storageRef);
  if (!full.startsWith(root + sep)) throw new Error('사진 위치가 보관 폴더 밖입니다.');
  return full;
}

export async function savePhotoFile(dataDir: string, buf: Buffer, info: ImageInfo, now: Date): Promise<{ storageRef: string; sha256: Buffer }> {
  const ext = info.contentType === 'image/jpeg' ? 'jpg' : 'webp';
  const ym = now.toISOString().slice(0, 7).replace('-', '/');
  const storageRef = `photos/${ym}/${randomUUID()}.${ext}`;
  const full = photoPath(dataDir, storageRef);
  await mkdir(dirname(full), { recursive: true, mode: 0o700 });
  await writeFile(full, buf, { mode: 0o600, flag: 'wx' });
  return { storageRef, sha256: createHash('sha256').update(buf).digest() };
}

export function readPhotoFile(dataDir: string, storageRef: string): Promise<Buffer> {
  return readFile(photoPath(dataDir, storageRef));
}

/** 파일 지우기(이미 없으면 그냥 넘어감) */
export async function deletePhotoFile(dataDir: string, storageRef: string): Promise<void> {
  await rm(photoPath(dataDir, storageRef), { force: true });
}

/**
 * 파기 작업(매일): 기한이 지났거나 동의를 철회한 사진을 DB에서 파기 표시하고 파일을 지운다.
 * ops_writer 역할 연결로 부른다(앱 역할은 파기 함수를 실행할 수 없음).
 */
export async function purgeDuePhotos(ops: Kysely<object>, dataDir: string): Promise<{ expired: number; withdrawn: number; fileErrors: number }> {
  const { rows } = await sql<{ photo_id: string; storage_ref: string; reason: string }>`SELECT * FROM photo.purge_due()`.execute(ops);
  let fileErrors = 0;
  for (const r of rows) {
    try {
      await deletePhotoFile(dataDir, r.storage_ref);
    } catch {
      fileErrors++; // 파일 삭제 실패는 다음 점검(selfcheck)에서 남은 파일로 드러난다
    }
  }
  return {
    expired: rows.filter((r) => r.reason === 'expired').length,
    withdrawn: rows.filter((r) => r.reason === 'consent_withdrawn').length,
    fileErrors,
  };
}
