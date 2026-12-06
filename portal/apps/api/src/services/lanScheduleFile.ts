// 호스트 도우미가 확인 전에 읽는 일정 파일. MAC·직원 없음. 범위 밖이면 도우미는 이 파일만 보고 바로 끝낸다.
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import type { Db } from '../db/index.ts';
import { DEFAULT_LAN_SCHEDULE, validateSchedule, type LanSchedule } from '../lan-attendance.ts';

export async function readLanSchedule(db: Db): Promise<{ enabled: boolean; schedule: LanSchedule }> {
  const rows = await db.selectFrom('core.setting').select(['key', 'value']).where('key', 'in', ['lan_attendance_enabled', 'lan_attendance_schedule']).execute();
  const enabledRow = rows.find((r) => r.key === 'lan_attendance_enabled')?.value;
  const scheduleRow = rows.find((r) => r.key === 'lan_attendance_schedule')?.value;
  const parsed = validateSchedule(scheduleRow);
  return {
    enabled: enabledRow === true,
    schedule: parsed.ok ? parsed.schedule : DEFAULT_LAN_SCHEDULE,
  };
}

/** 일정 파일을 원자적으로 갈아 끼운다. 폴더가 없으면 조용히 건너뛴다. */
export async function publishLanSchedule(db: Db, dir: string | null): Promise<void> {
  if (!dir) return;
  const state = await readLanSchedule(db);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.schedule.${process.pid}.tmp`);
  await writeFile(tmp, `${JSON.stringify({ enabled: state.enabled, ranges: state.schedule.ranges })}\n`, { mode: 0o640 });
  await chmod(tmp, 0o640);
  await rename(tmp, join(dir, 'schedule.json'));
}

/** 하루가 지난 원본 확인을 지운다. 출석 시각은 남긴다. */
export async function purgeLanObservations(db: Db): Promise<void> {
  await sql`SELECT attendance.lan_purge_observations()`.execute(db);
}
