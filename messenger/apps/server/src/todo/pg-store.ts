// M4 할 일 DB 저장소(포털 0031: messenger.round_item·todo_task·todo_word_day·todo_word_hidden·todo_setting).
// 메모리 저장소(TodoStore)와 같은 모양(TodoRepo). 설정 TODO_STORE=db 일 때 쓴다.
//   - 날짜는 DB 함수 messenger.clinic_today()(서울 날짜)로만 찍는다(앱 시계로 날짜를 정하지 않음).
//   - 자주 쓰는 말: 낱말 × 쓴 날짜만 남긴다(메모 문장·환자 이름 없음). 최근 14일 안 서로 다른 3일 이상 쓴 낱말만 버튼.
//   - 연관 문구: todo_phrase_day(prev2 없으면 NULL, prev1, word, 날짜). 같은 날 같은 줄은 ON CONFLICT DO NOTHING.
//     messenger_app 권한은 SELECT·INSERT·DELETE 뿐. ×로 지운 낱말은 그 낱말이 들어간 줄을 메신저가 지운다.
//   - 원장 설정: chairs, device_kinds({기기 uuid: chair|room|desk|lab|owner}), lab_device_ids(호환용 — device_kinds 의 lab 과 함께 씀),
//     rounds.second_doctor_staff_id(uuid|null), rounds.chair_default_doctor({체어 이름: staff uuid|'owner'}).
//   - 두 원장 동선: round_item.doctor_staff_id(NULL = 대표원장). 보낸 할 일: todo_task.from_device_id 로 짝(없으면 보낸 곳 이름).
import { type Kysely, sql } from 'kysely';
import { ChatError } from '../chat/store.js';
import type { Database } from '../db.js';
import {
  type Chip, cleanChairs, DEFAULT_CHAIRS, dayMinusDays, isChairName, KIND_CODE, LEARN_MIN_DAYS, LEARN_WINDOW_DAYS, OWNER_DOCTOR, type PcKind,
  PC_KINDS, PhraseMemory, type AssignResult, type ReceptionItem, type ReceptionRepo, roundTextOf, rankNextWords, rankWordChips, type RoundItem, type SentTask, type Target, TASK_KEEP_DAYS, type TodoRepo,
  type TodoSettings, type SettingsPatch, UUID_RE, wordRuns,
} from './store.js';

const KIND_OF_CODE = Object.fromEntries(PC_KINDS.map((k) => [KIND_CODE[k], k])) as Record<string, PcKind>;
type SettingKey = 'chairs' | 'lab_device_ids' | 'device_kinds' | 'rounds.second_doctor_staff_id' | 'rounds.chair_default_doctor';
/** 0031 낱말 규칙: 1~8자, 공백 없음 */
const isStoredWord = (w: string) => Array.from(w).length >= 1 && Array.from(w).length <= 8 && !/\s/u.test(w);
/** 0031 from_place·done_by: 1~40자 */
const label40 = (s: string) => Array.from(s.trim()).slice(0, 40).join('') || '(이름 없음)';

type RoundRow = { id: string; chair: string | null; text: string; done: boolean; created_at: Date; doctor_staff_id?: string | null; reception_item_id?: string | null; patient_name?: string | null; done_at?: Date | null; home_at?: Date | null; reception_created_at?: Date | null };
type TaskRow = { id: string; target: Target; text: string; from_place: string; done: boolean; done_at: Date | null; done_by: string | null; created_at: Date; from_device_id?: string | null };
const toRound = (r: RoundRow): RoundItem => ({
  id: r.id, chair: r.chair, text: r.text, done: r.done, createdAt: r.created_at.toISOString(), doctorStaffId: r.doctor_staff_id ?? null,
  ...(r.done_at !== undefined ? { doneAt: r.done_at ? r.done_at.toISOString() : null } : {}),
  ...(r.home_at !== undefined ? { homeAt: r.home_at ? r.home_at.toISOString() : null } : {}),
  ...(r.reception_item_id ? { receptionId: r.reception_item_id, patientName: r.patient_name ?? null, receptionAt: r.reception_created_at ? r.reception_created_at.toISOString() : null } : {}),
});
const toTask = (t: TaskRow): SentTask => ({
  id: t.id, target: t.target, text: t.text, from: t.from_place, done: t.done,
  doneAt: t.done_at ? t.done_at.toISOString() : null, doneBy: t.done_by, createdAt: t.created_at.toISOString(), fromDeviceId: t.from_device_id ?? null,
});
const today = sql<string>`messenger.clinic_today()`;

export class PgTodoStore implements TodoRepo, ReceptionRepo {
  constructor(private readonly db: Kysely<Database>) {}

  private roundCols() {
    return ['id', 'chair', 'text', 'done', 'created_at', 'doctor_staff_id'] as const;
  }

  private async clinicToday(): Promise<string> {
    const { rows } = await sql<{ d: string }>`SELECT messenger.clinic_today()::text AS d`.execute(this.db);
    return rows[0]!.d;
  }

  private async hidden(): Promise<Set<string>> {
    const rows = await this.db.selectFrom('messenger.todo_word_hidden').select('word').execute();
    return new Set(rows.map((r) => r.word));
  }

  async getSettings(): Promise<TodoSettings> {
    const rows = await this.db.selectFrom('messenger.todo_setting').select(['key', 'value']).execute();
    const get = (k: SettingKey) => rows.find((r) => r.key === k)?.value as unknown;
    const chairs = get('chairs') as string[] | undefined;
    const kinds: Record<string, PcKind> = {};
    // device_kinds 가 기준. lab_device_ids 만 있는 예전 값도 기공사로 읽는다
    for (const id of (get('lab_device_ids') as string[] | undefined) ?? []) kinds[id] = '기공사';
    for (const [id, code] of Object.entries((get('device_kinds') as Record<string, string> | undefined) ?? {})) if (KIND_OF_CODE[code]) kinds[id] = KIND_OF_CODE[code]!;
    const second = get('rounds.second_doctor_staff_id');
    const cdd = get('rounds.chair_default_doctor');
    return {
      chairs: chairs?.length ? [...chairs] : [...DEFAULT_CHAIRS],
      deviceKinds: kinds,
      secondDoctorStaffId: typeof second === 'string' ? second : null,
      chairDefaultDoctor: cdd && typeof cdd === 'object' && !Array.isArray(cdd) ? { ...(cdd as Record<string, string>) } : {},
    };
  }

  async setSettings(next: SettingsPatch): Promise<TodoSettings> {
    const writes: { key: SettingKey; value: unknown }[] = [];
    if (next.chairs) {
      const chairs = cleanChairs(next.chairs);
      if (!chairs) throw new ChatError(400, 'bad_chairs', '체어 이름은 1~12자, 앞뒤 공백 없이 적어 주세요.');
      writes.push({ key: 'chairs', value: chairs });
    }
    if (next.deviceKinds) {
      const entries = Object.entries(next.deviceKinds);
      if (entries.some(([id]) => !UUID_RE.test(id))) throw new ChatError(400, 'bad_device', '없는 기기입니다.');
      // 두 키를 같이 쓴다: device_kinds 전체 + 호환용 lab_device_ids(= 기공사인 기기)
      writes.push({ key: 'device_kinds', value: Object.fromEntries(entries.map(([id, k]) => [id, KIND_CODE[k]])) });
      writes.push({ key: 'lab_device_ids', value: entries.filter(([, k]) => k === '기공사').map(([id]) => id) });
    }
    if (next.secondDoctorStaffId !== undefined) {
      if (next.secondDoctorStaffId !== null && !UUID_RE.test(next.secondDoctorStaffId)) throw new ChatError(400, 'bad_staff', '없는 직원입니다.');
      writes.push({ key: 'rounds.second_doctor_staff_id', value: next.secondDoctorStaffId });
    }
    if (next.chairDefaultDoctor) {
      const e = Object.entries(next.chairDefaultDoctor);
      if (e.some(([c, d]) => !isChairName(c) || (d !== OWNER_DOCTOR && !UUID_RE.test(d)))) throw new ChatError(400, 'bad_chair_doctor', '체어별 원장 설정이 잘못되었습니다.');
      writes.push({ key: 'rounds.chair_default_doctor', value: next.chairDefaultDoctor });
    }
    if (writes.length)
      await this.db.transaction().execute(async (trx) => {
        for (const w of writes)
          await trx
            .insertInto('messenger.todo_setting')
            .values({ key: w.key, value: sql`${JSON.stringify(w.value)}::jsonb` as never })
            .onConflict((oc) => oc.column('key').doUpdateSet({ value: sql`excluded.value` as never, updated_at: sql`now()` as never }))
            .execute();
      });
    return this.getSettings();
  }

  // ── 동선 줄 상태 확장(원장님 2026-11-03) — 포털에 아직 없을 수 있어 실패하면 조용히 메모리로(요청서 docs/requests/rounds-wait-assist.md) ──
  private reasonsKey = true;
  /** todo_setting 'rounds.wait_reasons'(문자열 배열). 키가 없거나 읽기 실패 → null */
  async loadWaitReasons(): Promise<string[] | null> {
    const { rows } = await sql<{ value: unknown }>`SELECT value FROM messenger.todo_setting WHERE key = 'rounds.wait_reasons'`.execute(this.db);
    const v = rows[0]?.value;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  }
  /** 포털이 키를 허용하기 전에는 CHECK 위반(23514) → 그 뒤로는 시도하지 않고 false */
  async saveWaitReasons(list: string[]): Promise<boolean> {
    if (!this.reasonsKey) return false;
    try {
      await sql`INSERT INTO messenger.todo_setting (key, value) VALUES ('rounds.wait_reasons', ${JSON.stringify(list)}::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`.execute(this.db);
      return true;
    } catch (err) {
      if ((err as { code?: string }).code === '23514') this.reasonsKey = false;
      return false;
    }
  }
  private excludeKey = true;
  /** todo_setting 'rounds.assistant_exclude'(staff_id 배열). 포털이 키를 허용하기 전에는 null */
  async loadAssistantExclude(): Promise<string[] | null> {
    const { rows } = await sql<{ value: unknown }>`SELECT value FROM messenger.todo_setting WHERE key = 'rounds.assistant_exclude'`.execute(this.db);
    const v = rows[0]?.value;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  }
  async saveAssistantExclude(ids: string[]): Promise<boolean> {
    if (!this.excludeKey) return false;
    try {
      await sql`INSERT INTO messenger.todo_setting (key, value) VALUES ('rounds.assistant_exclude', ${JSON.stringify(ids)}::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`.execute(this.db);
      return true;
    } catch (err) {
      if ((err as { code?: string }).code === '23514') this.excludeKey = false;
      return false;
    }
  }

  /** 완료 7일 지난 할 일, 14일 지난 낱말 날짜를 지운다(포털 매일 00:05 지우기와 같은 기준 — 겹쳐도 무해) */
  async purgeOld(): Promise<number> {
    const r = await this.db
      .deleteFrom('messenger.todo_task')
      .where('done', '=', true)
      .where('done_at', '<=', sql<Date>`now() - make_interval(days => ${TASK_KEEP_DAYS})`)
      .executeTakeFirst();
    await this.db.deleteFrom('messenger.todo_word_day').where('clinic_day', '<', sql<string>`${today} - ${LEARN_WINDOW_DAYS - 1}::int`).execute();
    await this.db.deleteFrom('messenger.todo_phrase_day').where('clinic_day', '<', sql<string>`${today} - ${LEARN_WINDOW_DAYS - 1}::int`).execute();
    return Number(r.numDeletedRows);
  }

  /** 서울 날짜가 지난 원장 동선을 지운다 */
  async purgeIfNewDay(): Promise<number> {
    const r = await this.db.deleteFrom('messenger.round_item').where('clinic_day', '<', today).executeTakeFirst();
    if (await this.receptionAvailable()) await this.db.deleteFrom('messenger.reception_item').where('clinic_day', '<', today).execute();
    return Number(r.numDeletedRows);
  }

  async listRounds(): Promise<RoundItem[]> {
    await this.purgeIfNewDay();
    const times = await this.timesAvailable();
    const timeSql = times ? sql`, r.done_at, r.home_at` : sql``;
    if (await this.receptionAvailable()) {
      // 이름은 접수 줄에서 읽는다(round_item 에 복사하지 않음)
      const { rows } = await sql<RoundRow>`
        SELECT r.id, r.chair, r.text, r.done, r.created_at, r.doctor_staff_id, r.reception_item_id,
               p.patient_name, p.created_at AS reception_created_at ${timeSql}
          FROM messenger.round_item r
          LEFT JOIN messenger.reception_item p ON p.id = r.reception_item_id
         WHERE r.clinic_day = messenger.clinic_today()
         ORDER BY r.done, r.position, r.created_at`.execute(this.db);
      return rows.map(toRound);
    }
    const { rows } = await sql<RoundRow>`
      SELECT r.id, r.chair, r.text, r.done, r.created_at, r.doctor_staff_id ${timeSql}
        FROM messenger.round_item r
       WHERE r.clinic_day = messenger.clinic_today()
       ORDER BY r.done, r.position, r.created_at`.execute(this.db);
    return rows.map(toRound);
  }

  private nextPosition = sql<number>`(SELECT COALESCE(max(position) + 1, 0) FROM messenger.round_item WHERE clinic_day = messenger.clinic_today())`;

  async addRound(input: { chair: string | null; text: string; doctorStaffId?: string | null }): Promise<RoundItem> {
    await this.purgeIfNewDay();
    const row = await this.db
      .insertInto('messenger.round_item')
      .values({ chair: input.chair, text: input.text, position: this.nextPosition, doctor_staff_id: input.doctorStaffId ?? null })
      .returning(this.roundCols())
      .executeTakeFirstOrThrow();
    await this.learn(input.text);
    return toRound(row);
  }

  /** 낱말 × 날짜만 남긴다(메모 문장 없음). 지운 낱말은 배우지 않는다. 환자 이름은 절대 넣지 않는다 */
  private async learn(text: string): Promise<void> {
    const runs = wordRuns(text, await this.hidden());
    const words = [...new Set(runs.flat())].filter(isStoredWord);
    if (words.length)
      await this.db.insertInto('messenger.todo_word_day').values(words.map((word) => ({ word }))).onConflict((oc) => oc.doNothing()).execute();
    // 연관 문구: (앞앞말|NULL, 앞말, 말) × 오늘. 0031 낱말 규칙에 안 맞는 줄은 넣지 않는다
    const phrases = new Map<string, { prev2: string | null; prev1: string; word: string }>();
    for (const run of runs)
      for (let i = 1; i < run.length; i++) {
        const add = (prev2: string | null, prev1: string, word: string) => {
          if ((prev2 === null || isStoredWord(prev2)) && isStoredWord(prev1) && isStoredWord(word)) phrases.set(`${prev2}\t${prev1}\t${word}`, { prev2, prev1, word });
        };
        add(null, run[i - 1]!, run[i]!);
        if (i >= 2) add(run[i - 2]!, run[i - 1]!, run[i]!);
      }
    if (phrases.size) await this.db.insertInto('messenger.todo_phrase_day').values([...phrases.values()]).onConflict((oc) => oc.doNothing()).execute();
  }

  async moveRound(id: string, toIndex: number): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    return this.db.transaction().execute(async (trx) => {
      const open = await trx
        .selectFrom('messenger.round_item')
        .select(['id', 'position', 'doctor_staff_id'])
        .where('clinic_day', '=', today)
        .where('done', '=', false)
        .orderBy('position')
        .orderBy('created_at')
        .forUpdate()
        .execute();
      const me = open.find((r) => r.id === id);
      if (!me) return false;
      // 같은 원장 줄끼리만 순서를 바꾸고, 0..n-1 로 다시 번호를 매긴다(다른 원장 줄과 놓인 자리는 그대로)
      const same = (r: { doctor_staff_id?: string | null }) => (r.doctor_staff_id ?? null) === (me.doctor_staff_id ?? null);
      const mine = open.filter((r) => same(r) && r.id !== id);
      mine.splice(Math.max(0, Math.min(toIndex, mine.length)), 0, me);
      let k = 0;
      const ids = open.map((r) => (same(r) ? mine[k++]!.id : r.id));
      for (const [i, rid] of ids.entries()) await trx.updateTable('messenger.round_item').set({ position: i }).where('id', '=', rid).execute();
      return true;
    });
  }

  async moveRoundToDoctor(id: string, doctorStaffId: string | null, toIndex?: number): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    // 다른 원장 목록 맨 아래 = 오늘 줄 중 가장 큰 position + 1
    const r = await this.db
      .updateTable('messenger.round_item')
      .set({ doctor_staff_id: doctorStaffId, position: this.nextPosition })
      .where('id', '=', id)
      .executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) return false;
    if (toIndex !== undefined) await this.moveRound(id, toIndex);
    return true;
  }

  async setRoundDone(id: string, done: boolean): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    const times = await this.timesAvailable();
    // 되돌린 줄은 끝나지 않은 줄 맨 아래로. 0034 가 있으면 마무리·귀가 시각도 같이.
    const r = await this.db
      .updateTable('messenger.round_item')
      .set(
        done
          ? (times ? { done, done_at: sql<Date>`now()` } : { done })
          : (times ? { done, done_at: null, home_at: null, position: this.nextPosition } : { done, position: this.nextPosition }),
      )
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  async setRoundHome(id: string, home: boolean): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    if (!(await this.timesAvailable())) return false;
    const r = await this.db
      .updateTable('messenger.round_item')
      .set({ home_at: home ? sql<Date>`now()` : null })
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  async setRoundText(id: string, text: string): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    const r = await this.db.updateTable('messenger.round_item').set({ text }).where('id', '=', id).executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  async removeRound(id: string): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    const r = await this.db.deleteFrom('messenger.round_item').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows) > 0;
  }

  async chips(): Promise<Chip[]> {
    await this.purgeOld();
    const [{ chairs }, hidden, rows] = await Promise.all([
      this.getSettings(),
      this.hidden(),
      this.db
        .selectFrom('messenger.todo_word_day')
        .select(['word', sql<number>`count(DISTINCT clinic_day)::int`.as('n')])
        .where('clinic_day', '>=', sql<string>`${today} - ${LEARN_WINDOW_DAYS - 1}::int`)
        .groupBy('word')
        .having(sql<number>`count(DISTINCT clinic_day)`, '>=', LEARN_MIN_DAYS)
        .execute(),
    ]);
    const learned = new Map(rows.map((r) => [r.word, r.n] as [string, number]));
    return [...chairs.map((c): Chip => ({ kind: 'chair', label: c, chair: c })), ...rankWordChips(learned, hidden)];
  }

  async removeChip(word: string): Promise<void> {
    if (isStoredWord(word)) {
      await this.db.transaction().execute(async (trx) => {
        await trx.insertInto('messenger.todo_word_hidden').values({ word }).onConflict((oc) => oc.doNothing()).execute();
        await trx.deleteFrom('messenger.todo_word_day').where('word', '=', word).execute();
        // 숨긴 낱말이 들어간 연관 문구 줄도 지운다(포털 0031: 메신저가 DELETE)
        await trx.deleteFrom('messenger.todo_phrase_day').where((eb) => eb.or([eb('prev2', '=', word), eb('prev1', '=', word), eb('word', '=', word)])).execute();
      });
    }
  }

  async nextWords(after: string[]): Promise<{ level: number; words: string[] }> {
    const top = (await this.chips()).filter((c) => c.kind === 'word').map((c) => c.label);
    const hidden = await this.hidden();
    // 필요한 앞말 줄만 읽어 같은 순위 규칙(rankNextWords)에 넣는다
    const p1s = [...new Set(after.filter(Boolean).slice(-2))].filter(isStoredWord);
    const phrases = new PhraseMemory();
    if (p1s.length) {
      const rows = await this.db
        .selectFrom('messenger.todo_phrase_day')
        .select(['prev2', 'prev1', 'word', sql<string>`clinic_day::text`.as('day')])
        .where('prev1', 'in', p1s)
        .where('clinic_day', '>=', sql<string>`${today} - ${LEARN_WINDOW_DAYS - 1}::int`)
        .execute();
      for (const r of rows) phrases.add(r.prev2 ?? '', r.prev1, r.word, r.day);
    }
    return rankNextWords(after, hidden, phrases, top);
  }

  private flowCheck: { ok: boolean; at: number } | null = null;
  async workflowAvailable(): Promise<boolean> {
    const c = this.flowCheck;
    if (c && (c.ok || Date.now() - c.at < 60_000)) return c.ok;
    const { rows } = await sql<{ ok: boolean }>`
      SELECT to_regclass('messenger.todo_workflow') IS NOT NULL
         AND to_regclass('messenger.todo_workflow_step') IS NOT NULL
         AND to_regclass('messenger.todo_workflow_run') IS NOT NULL
         AND to_regclass('messenger.todo_chain_event') IS NOT NULL
         AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'todo_task' AND column_name = 'chain_step') AS ok`.execute(this.db);
    this.flowCheck = { ok: !!rows[0]?.ok, at: Date.now() };
    return this.flowCheck.ok;
  }

  async workflows(): Promise<{ available: boolean; items: import('./store.js').WorkflowView[] }> {
    if (!(await this.workflowAvailable())) return { available: false, items: [] };
    const { rows } = await sql<{ key: string; name: string; position: number; title: string; assignee_target: string }>`
      SELECT w.key, w.name, s.position, s.title, s.assignee_target
        FROM messenger.todo_workflow w
        JOIN messenger.todo_workflow_step s ON s.workflow_id = w.id
       WHERE w.active
       ORDER BY w.key, s.position`.execute(this.db);
    const items: import('./store.js').WorkflowView[] = [];
    for (const r of rows) {
      let w = items.find((x) => x.key === r.key);
      if (!w) items.push(w = { key: r.key, name: r.name, steps: [] });
      w.steps.push({ position: r.position, title: r.title, assignee: r.assignee_target as import('./store.js').StepAssignee });
    }
    return { available: true, items };
  }

  async sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; requesterTarget?: Target; workflowKey?: null }): Promise<SentTask>;
  async sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; requesterTarget?: Target; workflowKey: string }): Promise<SentTask | 'unknown_workflow' | 'workflow_off'>;
  async sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; workflowKey?: string | null; requesterTarget?: Target }): Promise<SentTask | 'unknown_workflow' | 'workflow_off'> {
    const dev = input.fromDeviceId && UUID_RE.test(input.fromDeviceId) ? input.fromDeviceId : null;
    if (input.workflowKey) {
      if (!(await this.workflowAvailable())) return 'workflow_off';
      const seat = input.requesterTarget && input.requesterTarget !== '전체' ? input.requesterTarget : input.target;
      const title = input.text.trim() || input.workflowKey;
      const { rows } = await sql<TaskRow>`
        WITH wf AS (SELECT id, name FROM messenger.todo_workflow WHERE key = ${input.workflowKey} AND active),
             step AS (SELECT * FROM messenger.todo_workflow_step WHERE workflow_id = (SELECT id FROM wf) AND position = 1),
             run AS (
               INSERT INTO messenger.todo_workflow_run (workflow_id, started_by_device_id, requester_target, note)
               SELECT id, ${dev}::uuid, ${seat}, ${input.text} FROM wf RETURNING id
             ),
             task AS (
               INSERT INTO messenger.todo_task (target, text, from_place, from_device_id, run_id, chain_step)
               SELECT CASE WHEN step.assignee_target = 'requester' THEN ${seat} ELSE step.assignee_target END,
                      CASE WHEN ${title} = '' THEN (SELECT name FROM wf) ELSE ${title} END,
                      ${label40(input.from)}, ${dev}::uuid, run.id, step.position
                 FROM step, run
               RETURNING id, target, text, from_place, done, done_at, done_by, created_at, from_device_id
             ),
             ev AS (
               INSERT INTO messenger.todo_chain_event (task_id, position, title, actor_target, actor_label, note)
               SELECT id, 0, '요청', ${seat}, ${label40(input.from)}, ${input.text} FROM task
               RETURNING task_id
             )
        SELECT id, target, text, from_place, done, done_at, done_by, created_at, from_device_id FROM task`.execute(this.db);
      const row = rows[0];
      if (!row) return 'unknown_workflow';
      return toTask(row);
    }
    const row = await this.db
      .insertInto('messenger.todo_task')
      .values({ target: input.target, text: input.text, from_place: label40(input.from), from_device_id: dev })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toTask(row);
  }

  async listTasks(me: { target: Target; from: string; deviceId?: string | null; owner?: boolean }): Promise<{ all: SentTask[]; received: SentTask[]; sent: SentTask[] }> {
    await this.purgeOld();
    const q = () => this.db.selectFrom('messenger.todo_task').selectAll().orderBy('created_at', 'desc').orderBy('id', 'desc');
    const [all, received, sent] = await Promise.all([
      q().where('target', '=', '전체').execute(),
      q().where('target', '=', me.target).execute(),
      // 보낸 기기로 짝을 맞추고, 기기가 지워져 NULL 이 된 줄만 이름으로
      q()
        .where((eb) => {
          const byName = eb.and([eb('from_device_id', 'is', null), eb('from_place', '=', label40(me.from))]);
          return me.deviceId && UUID_RE.test(me.deviceId) ? eb.or([eb('from_device_id', '=', me.deviceId), byName]) : byName;
        })
        .execute(),
    ]);
    let sentRows: TaskRow[] = sent;
    if (await this.workflowAvailable()) {
      try {
        const { rows } = await sql<TaskRow>`
          SELECT t.id, t.target, t.text, t.from_place, t.done, t.done_at, t.done_by, t.created_at, t.from_device_id
            FROM messenger.todo_task t
            JOIN messenger.todo_workflow_run r ON r.id = t.run_id
           WHERE t.run_id IS NOT NULL
             AND (
               ${!!me.owner}
               OR r.requester_target = ${me.target}
               OR EXISTS (
                 SELECT 1 FROM messenger.todo_workflow_step s
                  WHERE s.workflow_id = r.workflow_id
                    AND (s.assignee_target = ${me.target}
                      OR (s.assignee_target = 'requester' AND r.requester_target = ${me.target}))
               )
             )`.execute(this.db);
        const have = new Set([...received, ...sent].map((r) => r.id));
        sentRows = [...sent, ...rows.filter((r) => !have.has(r.id) && r.target !== me.target && r.target !== '전체')];
      } catch {
        sentRows = sent;
      }
    }
    const enrich = (row: TaskRow): SentTask => {
      const base = toTask(row);
      const canManage = !!me.owner || (!!me.deviceId && base.fromDeviceId === me.deviceId);
      return { ...base, canManage };
    };
    const pack = async (rows: TaskRow[]) => this.decorate(rows.map(enrich));
    return { all: await pack(all), received: await pack(received), sent: await pack(sentRows) };
  }

  private async decorate(tasks: SentTask[]): Promise<SentTask[]> {
    if (!tasks.length || !(await this.workflowAvailable())) return tasks;
    try {
      const ids = tasks.map((t) => t.id);
      const idSql = sql.join(ids.map((id) => sql`${id}::uuid`));
      const steps = await sql<{
        task_id: string; chain_step: number | null; done: boolean; wf_key: string; wf_name: string; run_status: 'running' | 'done' | 'cancelled';
        note: string; requester_target: Target; position: number; step_title: string; assignee_target: string;
      }>`
        SELECT t.id AS task_id, t.chain_step, t.done, w.key AS wf_key, w.name AS wf_name, r.status AS run_status,
               r.note, r.requester_target, s.position, s.title AS step_title, s.assignee_target
          FROM messenger.todo_task t
          JOIN messenger.todo_workflow_run r ON r.id = t.run_id
          JOIN messenger.todo_workflow w ON w.id = r.workflow_id
          JOIN messenger.todo_workflow_step s ON s.workflow_id = w.id
         WHERE t.id IN (${idSql})`.execute(this.db);
      const events = await sql<{ task_id: string; position: number; title: string; actor_target: string; actor_label: string; note: string; created_at: Date }>`
        SELECT task_id, position, title, actor_target, actor_label, note, created_at
          FROM messenger.todo_chain_event
         WHERE task_id IN (${idSql})`.execute(this.db);
      const byTask = new Map<string, typeof steps.rows>();
      for (const r of steps.rows) {
        const list = byTask.get(r.task_id) ?? [];
        list.push(r);
        byTask.set(r.task_id, list);
      }
      return tasks.map((t) => {
        const rows = (byTask.get(t.id) ?? []).slice().sort((a, b) => a.position - b.position);
        const head = rows[0];
        if (!head) return t;
        const ev = events.rows.filter((e) => e.task_id === t.id);
        const request = ev.find((e) => e.position === 0);
        const who = (assignee: string): Target => (assignee === 'requester' ? head.requester_target : assignee) as Target;
        const chainSteps: import('./store.js').ChainStep[] = [
          { position: 0, title: '요청', who: head.requester_target, state: 'done', at: request?.created_at.toISOString() ?? null, by: request?.actor_label ?? null, note: request?.note ?? head.note },
          ...rows.map((s): import('./store.js').ChainStep => {
            const doneEv = ev.find((e) => e.position === s.position);
            const state: import('./store.js').ChainStep['state'] = doneEv ? 'done' : head.run_status === 'running' && head.chain_step === s.position ? 'now' : 'wait';
            return { position: s.position, title: s.step_title, who: who(s.assignee_target), state, at: doneEv?.created_at.toISOString() ?? null, by: doneEv?.actor_label ?? null, note: doneEv?.note ?? '' };
          }),
        ];
        const now = chainSteps.find((s) => s.state === 'now');
        const step = now
          ? { position: now.position, total: rows.length, note: head.note, workflowName: head.wf_name, workflowKey: head.wf_key, runStatus: head.run_status, next: null }
          : undefined;
        return { ...t, chain: { key: head.wf_key, name: head.wf_name, steps: chainSteps }, ...(step ? { step } : {}) };
      });
    } catch {
      return tasks;
    }
  }

  async setTaskDone(id: string, done: boolean, by: string, me: Target, next?: import('./store.js').NextTask, note = ''): Promise<'ok' | 'not_found' | 'not_target' | 'next_done'> {
    if (!UUID_RE.test(id)) return 'not_found';
    const on = await this.workflowAvailable();
    if (!on) {
      const base = await this.db.transaction().execute(async (trx) => {
        const t = await trx.selectFrom('messenger.todo_task').select(['target', 'done', 'from_place', 'from_device_id']).where('id', '=', id).forUpdate().executeTakeFirst();
        if (!t) return 'not_found' as const;
        if (t.target !== me && t.target !== '전체') return 'not_target' as const;
        if (done && t.done) return 'ok' as const;
        await trx.updateTable('messenger.todo_task').set(done ? { done: true, done_at: sql<Date>`now()`, done_by: label40(by) } : { done: false, done_at: null, done_by: null }).where('id', '=', id).execute();
        if (done && next) {
          await trx.insertInto('messenger.todo_task').values({ target: next.target, text: next.title, from_place: t.from_place, from_device_id: t.from_device_id }).execute();
        }
        return 'ok' as const;
      });
      return base;
    }
    return this.db.transaction().execute(async (trx) => {
      const { rows } = await sql<{
        target: Target; done: boolean; from_place: string; from_device_id: string | null;
        run_id: string | null; chain_step: number | null; run_status: string | null;
        workflow_id: string | null; requester_target: string | null;
      }>`
        SELECT t.target, t.done, t.from_place, t.from_device_id, t.run_id, t.chain_step,
               r.status AS run_status, r.workflow_id, r.requester_target
          FROM messenger.todo_task t
          LEFT JOIN messenger.todo_workflow_run r ON r.id = t.run_id
         WHERE t.id = ${id}::uuid
         FOR UPDATE OF t`.execute(trx);
      const t = rows[0];
      if (!t) return 'not_found';
      if (!t.run_id || t.chain_step == null || !t.workflow_id) {
        if (t.target !== me && t.target !== '전체') return 'not_target';
        if (done && t.done) return 'ok';
        await sql`UPDATE messenger.todo_task SET done = ${done}, done_at = CASE WHEN ${done} THEN now() ELSE NULL END, done_by = CASE WHEN ${done} THEN ${label40(by)} ELSE NULL END WHERE id = ${id}::uuid`.execute(trx);
        if (done && next) {
          await sql`INSERT INTO messenger.todo_task (target, text, from_place, from_device_id) VALUES (${next.target}, ${next.title}, ${t.from_place}, ${t.from_device_id}::uuid)`.execute(trx);
        }
        return 'ok';
      }
      const memo = note.slice(0, 60);
      if (!done) {
        const latest = (await sql<{ position: number; actor_target: Target }>`
          SELECT position, actor_target FROM messenger.todo_chain_event
           WHERE task_id = ${id}::uuid AND position > 0
           ORDER BY position DESC LIMIT 1`.execute(trx)).rows[0];
        if (!latest) return 'ok';
        if (latest.actor_target !== me && latest.actor_target !== '전체') return 'next_done';
        await sql`DELETE FROM messenger.todo_chain_event WHERE task_id = ${id}::uuid AND position = ${latest.position}`.execute(trx);
        await sql`UPDATE messenger.todo_task SET target = ${latest.actor_target}, chain_step = ${latest.position}, done = false, done_at = NULL, done_by = NULL WHERE id = ${id}::uuid`.execute(trx);
        await sql`UPDATE messenger.todo_workflow_run SET status = 'running' WHERE id = ${t.run_id}::uuid`.execute(trx);
        return 'ok';
      }
      if (t.done || t.run_status === 'done') return 'ok';
      if (t.target !== me && t.target !== '전체') return 'not_target';
      const cur = (await sql<{ title: string; assignee_target: string }>`
        SELECT title, assignee_target FROM messenger.todo_workflow_step
         WHERE workflow_id = ${t.workflow_id}::uuid AND position = ${t.chain_step}`.execute(trx)).rows[0];
      if (!cur) return 'ok';
      const who = (cur.assignee_target === 'requester' ? t.requester_target : cur.assignee_target) as Target;
      await sql`
        INSERT INTO messenger.todo_chain_event (task_id, position, title, actor_target, actor_label, note)
        VALUES (${id}::uuid, ${t.chain_step}, ${cur.title}, ${who}, ${label40(by)}, ${memo})
        ON CONFLICT (task_id, position) DO NOTHING`.execute(trx);
      const nxt = (await sql<{ position: number; assignee_target: string }>`
        SELECT position, assignee_target FROM messenger.todo_workflow_step
         WHERE workflow_id = ${t.workflow_id}::uuid AND position = ${t.chain_step + 1}`.execute(trx)).rows[0];
      if (!nxt) {
        await sql`UPDATE messenger.todo_task SET done = true, done_at = now(), done_by = ${label40(by)} WHERE id = ${id}::uuid`.execute(trx);
        await sql`UPDATE messenger.todo_workflow_run SET status = 'done' WHERE id = ${t.run_id}::uuid`.execute(trx);
        return 'ok';
      }
      const nextWho = (nxt.assignee_target === 'requester' ? t.requester_target : nxt.assignee_target) as Target;
      await sql`UPDATE messenger.todo_task SET target = ${nextWho}, chain_step = ${nxt.position}, done = false, done_at = NULL, done_by = NULL WHERE id = ${id}::uuid`.execute(trx);
      return 'ok';
    });
  }

  async setTaskText(id: string, text: string, who: { deviceId: string | null; owner: boolean }): Promise<'ok' | 'not_found' | 'forbidden'> {
    if (!UUID_RE.test(id)) return 'not_found';
    return this.db.transaction().execute(async (trx) => {
      const t = await trx.selectFrom('messenger.todo_task').select('from_device_id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!t) return 'not_found';
      if (!(who.owner || (who.deviceId && t.from_device_id && who.deviceId === t.from_device_id))) return 'forbidden';
      await trx.updateTable('messenger.todo_task').set({ text }).where('id', '=', id).execute();
      return 'ok';
    });
  }

  async removeTask(id: string, who: { deviceId: string | null; owner: boolean }): Promise<'ok' | 'not_found' | 'forbidden'> {
    if (!UUID_RE.test(id)) return 'not_found';
    return this.db.transaction().execute(async (trx) => {
      const t = await trx.selectFrom('messenger.todo_task').select('from_device_id').where('id', '=', id).forUpdate().executeTakeFirst();
      if (!t) return 'not_found';
      if (!(who.owner || (who.deviceId && t.from_device_id && who.deviceId === t.from_device_id))) return 'forbidden';
      await trx.deleteFrom('messenger.todo_task').where('id', '=', id).execute();
      return 'ok';
    });
  }

  // 포털 0034: round_item.done_at·home_at. 없으면 메모리 메타만 쓰고 엑셀은 못 만듦(배포 전 0034 필요)
  private timesCheck: { ok: boolean; at: number } | null = null;
  async timesAvailable(): Promise<boolean> {
    const c = this.timesCheck;
    if (c && (c.ok || Date.now() - c.at < 60_000)) return c.ok;
    const { rows } = await sql<{ ok: boolean }>`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'round_item' AND column_name = 'done_at')
         AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'round_item' AND column_name = 'home_at') AS ok`.execute(this.db);
    this.timesCheck = { ok: !!rows[0]?.ok, at: Date.now() };
    return this.timesCheck.ok;
  }

  async staffDisplayName(id: string): Promise<string | null> {
    if (!UUID_RE.test(id)) return null;
    try {
      const row = await this.db.selectFrom('messenger.v_person_directory').select(['name', 'display_name']).where('person_id', '=', id).executeTakeFirst();
      const n = (row?.display_name ?? '').trim() || (row?.name ?? '').trim();
      return n || null;
    } catch {
      return null;
    }
  }

  // ── 접수 대기(포털 요청 db/dev/m4-reception-portal-request.md). 표가 없으면 available=false → 화면이 기능을 숨김 ──
  private receptionCheck: { ok: boolean; at: number } | null = null;
  /** 표·열이 생겼는지 1분마다 다시 본다(생기면 그대로 기억) */
  async receptionAvailable(): Promise<boolean> {
    const c = this.receptionCheck;
    if (c && (c.ok || Date.now() - c.at < 60_000)) return c.ok;
    const { rows } = await sql<{ ok: boolean }>`
      SELECT to_regclass('messenger.reception_item') IS NOT NULL
         AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'round_item' AND column_name = 'reception_item_id') AS ok`.execute(this.db);
    this.receptionCheck = { ok: !!rows[0]?.ok, at: Date.now() };
    return this.receptionCheck.ok;
  }

  async listReception(): Promise<ReceptionItem[]> {
    if (!(await this.receptionAvailable())) return [];
    const rows = await this.db
      .selectFrom('messenger.reception_item')
      .select(['id', 'patient_name', 'note', 'created_at'])
      .where('clinic_day', '=', today)
      .where('assigned_at', 'is', null)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map((r) => ({ id: r.id, patientName: r.patient_name, note: r.note, createdAt: r.created_at.toISOString() }));
  }

  async addReception(input: { patientName: string; note: string; deviceId: string | null }): Promise<ReceptionItem> {
    const r = await this.db
      .insertInto('messenger.reception_item')
      .values({ patient_name: input.patientName, note: input.note, created_by_device_id: input.deviceId })
      .returning(['id', 'patient_name', 'note', 'created_at'])
      .executeTakeFirstOrThrow();
    // 메모만 배운다(환자 이름 칸은 넣지 않음)
    await this.learn(input.note);
    return { id: r.id, patientName: r.patient_name, note: r.note, createdAt: r.created_at.toISOString() };
  }

  async assignReception(id: string, input: { chair: string; doctorStaffId: string | null; deviceId: string | null }): Promise<AssignResult> {
    if (!UUID_RE.test(id)) return { ok: false, reason: 'not_found' };
    return this.db.transaction().execute(async (trx) => {
      // 줄 잠금 → 동시에 누르면 두 번째는 배정된 것을 본다
      const p = await trx.selectFrom('messenger.reception_item').select(['note', 'assigned_at']).where('id', '=', id).where('clinic_day', '=', today).forUpdate().executeTakeFirst();
      if (!p) return { ok: false, reason: 'not_found' } as const;
      if (p.assigned_at) return { ok: false, reason: 'already_assigned' } as const;
      const row = await trx
        .insertInto('messenger.round_item')
        .values({ chair: input.chair, text: roundTextOf(p.note), position: this.nextPosition, doctor_staff_id: input.doctorStaffId, reception_item_id: id })
        .returning(['id'])
        .executeTakeFirstOrThrow();
      await trx
        .updateTable('messenger.reception_item')
        .set({ assigned_at: sql<Date>`now()`, assigned_by_device_id: input.deviceId, assigned_round_item_id: row.id })
        .where('id', '=', id)
        .execute();
      const item = await trx
        .selectFrom('messenger.round_item as r')
        .leftJoin('messenger.reception_item as p', 'p.id', 'r.reception_item_id')
        .select(['r.id', 'r.chair', 'r.text', 'r.done', 'r.created_at', 'r.doctor_staff_id', 'r.reception_item_id', 'p.patient_name'])
        .where('r.id', '=', row.id)
        .executeTakeFirstOrThrow();
      return { ok: true, item: toRound(item) } as const;
    });
  }

  async unassignReception(id: string): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    return this.db.transaction().execute(async (trx) => {
      const p = await trx.selectFrom('messenger.reception_item').select(['assigned_at', 'assigned_round_item_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p?.assigned_at) return false;
      await trx.deleteFrom('messenger.round_item').where('reception_item_id', '=', id).execute();
      await trx.updateTable('messenger.reception_item').set({ assigned_at: null, assigned_by_device_id: null, assigned_round_item_id: null }).where('id', '=', id).execute();
      return true;
    });
  }

  async removeReception(id: string): Promise<boolean> {
    if (!UUID_RE.test(id)) return false;
    const r = await this.db.deleteFrom('messenger.reception_item').where('id', '=', id).where('assigned_at', 'is', null).executeTakeFirst();
    return Number(r.numDeletedRows) > 0;
  }
}
