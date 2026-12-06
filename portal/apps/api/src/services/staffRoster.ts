// 직원 명부 파일(staff-roster.json). 같은 서버 호스트의 기공장부(덴트웹 보고서 서비스, `dentweb` 계정)가
// 직원 고르기 목록을 채우려고 읽기만 한다. 앱은 그 서비스에 접속하지 않고, 마운트 폴더의 파일만 갈아 끼운다.
//
// - 사건 때만 쓴다: 직원 등록·수정·퇴사·자료 삭제(Q29) 직후(DB 커밋 뒤)와 서버를 켤 때 한 번. 타이머·주기 확인 없음.
// - 쓸 때마다 DB를 다시 읽어 파일 전체를 갈아 끼운다(임시 파일 → rename, atomicJson.ts — 덴트웹 연차 표시와 같은 방식).
// - generated_at만 바뀌면 쓰지 않는다.
// - 실패해도 직원 화면의 요청은 그대로 성공한다. 로그에 남기고 넘어간다(직원 이름은 로그에 내지 않는다).
// - 칸은 id·이름·재직 상태·직종 네 개뿐. 연락처·입사일·민감 정보는 넣지 않는다.
// - DB는 기존 r_owner 역할로 읽는다(새 역할·권한 없음).
import { join } from 'node:path';
import { sql } from 'kysely';
import type { AppDeps } from '../auth.ts';
import { inTx, type Trx } from '../db/index.ts';
import { seoulStamp } from './leaveSync.ts';
import { unchangedApartFromStamp, writeJsonAtomic } from './atomicJson.ts';

export const STAFF_ROSTER_VERSION = 1;
export const STAFF_ROSTER_FILE = 'staff-roster.json';

export type RosterStatus = 'active' | 'retired';

/** 파일 한 줄. 키 순서도 이대로 쓴다 */
export interface StaffRosterRow {
  id: string;
  name: string;
  status: RosterStatus;
  job_title: string;
}

export interface StaffRosterFile {
  version: typeof STAFF_ROSTER_VERSION;
  generated_at: string;
  rows: StaffRosterRow[];
}

/** DB에서 읽은 그대로(자료 삭제된 직원은 이미 뺀 것) */
export interface StaffRosterSource {
  id: string;
  name: string;
  status: string;
  job_title: string;
}

/**
 * 파일에 넣을 줄. 이름은 앞뒤 공백을 지운다. 직종은 화면(명부·직원 상세)에 보이는 값 그대로
 * (core.staff.job_title — 치과의사·치과기공사·치과위생사·간호조무사·코디네이터·없음).
 * 상태가 active·retired가 아니거나 이름이 비면 그 줄은 넣지 않는다(DB 제약상 생기지 않음).
 * 정렬: 이름(유니코드 순 = 가나다순), 같으면 id. 같은 DB면 늘 같은 순서라 "바뀐 것 없음"을 정확히 안다.
 */
export function buildStaffRoster(rows: readonly StaffRosterSource[]): StaffRosterRow[] {
  const out: StaffRosterRow[] = [];
  for (const r of rows) {
    if (r.status !== 'active' && r.status !== 'retired') continue;
    const name = r.name.trim();
    if (!name) continue;
    out.push({ id: r.id, name, status: r.status, job_title: r.job_title });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function staffRosterDocument(rows: StaffRosterRow[], now: Date): StaffRosterFile {
  return { version: STAFF_ROSTER_VERSION, generated_at: seoulStamp(now), rows };
}

/** core.staff 전부. 원장이 승인해 자료를 지운 직원(Q29 ③, ops.staff_retention_case.status = 'erased')만 뺀다 */
export async function loadStaffRosterSource(trx: Trx): Promise<StaffRosterSource[]> {
  return trx
    .selectFrom('core.staff as s')
    .select(['s.id', 's.name', 's.status', 's.job_title'])
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('ops.staff_retention_case as rc')
            .select(sql<number>`1`.as('one'))
            .whereRef('rc.staff_id', '=', 's.id')
            .where('rc.status', '=', 'erased'),
        ),
      ),
    )
    .execute();
}

/**
 * dir/staff-roster.json 을 지금 DB에 맞춘다. 내용(generated_at 제외)이 같으면 쓰지 않고 false.
 * 바뀌었으면 원자적으로 갈아 끼우고 true. 실패하면 던진다(부르는 쪽이 로그만 남긴다).
 */
export async function writeStaffRosterFile(dir: string, body: StaffRosterFile): Promise<boolean> {
  if (await unchangedApartFromStamp(join(dir, STAFF_ROSTER_FILE), body)) return false;
  await writeJsonAtomic(dir, STAFF_ROSTER_FILE, body);
  return true;
}

/** 한 번 읽고 쓴다. 폴더가 꺼져 있으면(null) 아무것도 하지 않고 false */
export async function publishStaffRoster(deps: Pick<AppDeps, 'db' | 'config' | 'clock'>): Promise<boolean> {
  const dir = deps.config.staffRosterDir;
  if (!dir) return false;
  const source = await inTx(deps.db, { role: 'r_owner' }, (trx) => loadStaffRosterSource(trx));
  return writeStaffRosterFile(dir, staffRosterDocument(buildStaffRoster(source), deps.clock()));
}

type ErrorLog = { error: (obj: object, msg: string) => void };

/** 폴더마다 하나만 돈다. 도는 중에 또 부르면 끝난 뒤 한 번 더(그 사이 커밋까지 반영) */
const running = new Map<string, { again: boolean; done: Promise<void> }>();

/**
 * 직원이 바뀐 뒤(DB 커밋 뒤) 부른다. 던지지 않는다 — 실패는 로그만 남기고 직원 요청은 그대로 성공한다.
 *
 * 동시에 여러 사건이 와도 순서가 꼬이지 않게 폴더마다 한 번에 하나만 돈다. 앞선 쓰기가 늦게 끝나
 * 새 내용을 옛 내용으로 덮는 일이 없도록, 도는 중에 온 요청은 하나로 묶어 끝난 뒤 DB를 다시 읽는다.
 * 돌려주는 Promise는 시험·기동용(요청 처리에서는 기다리지 않는다).
 */
export function queueStaffRosterPublish(deps: Pick<AppDeps, 'db' | 'config' | 'clock'>, log: ErrorLog): Promise<void> {
  const dir = deps.config.staffRosterDir;
  if (!dir) return Promise.resolve();
  const current = running.get(dir);
  if (current) {
    current.again = true;
    return current.done;
  }
  const state: { again: boolean; done: Promise<void> } = { again: false, done: Promise.resolve() };
  running.set(dir, state);
  state.done = (async () => {
    try {
      do {
        state.again = false;
        try {
          await publishStaffRoster(deps);
        } catch (error) {
          log.error({ err: (error as Error).message }, '직원 명부 파일을 쓰지 못했습니다');
        }
      } while (state.again);
    } finally {
      running.delete(dir);
    }
  })();
  return state.done;
}

/** 그 폴더에 도는 쓰기가 있으면 끝날 때까지(한 번 더 도는 것 포함). 없으면 바로. 새로 쓰지는 않는다(시험·종료용) */
export function whenStaffRosterIdle(dir: string): Promise<void> {
  return running.get(dir)?.done ?? Promise.resolve();
}
