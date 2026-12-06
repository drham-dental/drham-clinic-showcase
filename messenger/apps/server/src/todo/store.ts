// M4 할 일 두 모드 (Concept 19.5, 원장님 2026-10-31 20:13 · 20:22).
//   (가) 진료 중 '원장 동선': 순서 있는 짧은 메모 '체어 이름 – 진료 내용'(체어 이름은 원장 설정). 병원 날짜(Asia/Seoul)가 바뀌면 모두 지운다. 백업 없음.
//   (나) 진료 후 '할 일 보내기': 받을 곳(원장/기공사/데스크/진료실) + 짧은 글, 받은 쪽이 체크하면 보낸 쪽에도 '완료'.
//   '자주 쓰는 말': 진료 내용의 낱말과 쓴 횟수만 남긴다(메모 문장·환자 이름은 남기지 않음).
//
// [저장소 둘] TodoStore = 서버 메모리(시험·개발, 다시 켜면 비워짐). PgTodoStore(pg-store.ts) = 포털 0031 표. 설정 TODO_STORE=memory|db.
// 표 요청서는 db/dev/m4-portal-request.md, 포털 0031 초안 사본은 docs/portal-schema/0031_messenger_m4_todo.sql(PR #14, 병합 전).
import { randomUUID } from 'node:crypto';

export const TODO_TEXT_MAX = 60;
/** '전체' = 모든 자리에 보이는 할 일(원장님 2026-10-31 20:33) */
export const TARGETS = ['전체', '원장', '기공사', '데스크', '진료실'] as const;
export type Role = Exclude<(typeof TARGETS)[number], '전체'>;
export type Target = (typeof TARGETS)[number];

/** doctorStaffId: null = 대표원장, 아니면 설정의 2번째 원장(보존과) staff id (원장님 2026-10-31 21:04) */
/** receptionId·patientName: 접수에서 배정한 줄(이름은 round_item 에 복사하지 않고 접수 줄에서 읽음, 원장님 2026-10-31 21:31) */
export type RoundItem = { id: string; chair: string | null; text: string; done: boolean; createdAt: string; doctorStaffId: string | null; receptionId?: string | null; patientName?: string | null; /** 진료 마무리(V) 시각 — 포털 0034 done_at */ doneAt?: string | null; /** 귀가 시각 — 포털 0034 home_at. 있으면 오늘 목록에서 숨김 */ homeAt?: string | null; /** 접수 시각(reception_item.created_at). 접수 없는 줄은 없음 */ receptionAt?: string | null };
/** 연결 할 일 한 단계. requester = 시작한 자리의 역할 */
export type StepAssignee = 'requester' | Target;
export type ChainStep = {
  position: number; title: string; who: Target; state: 'done' | 'now' | 'wait';
  at: string | null; by: string | null; note: string;
};
/** 한 업무의 단계. 카드는 하나고, 체크하면 차례만 넘어간다. */
export type TaskChain = { key: string; name: string; steps: ChainStep[] };
export type TaskStep = {
  position: number; total: number; note: string; workflowName: string; workflowKey: string;
  runStatus: 'running' | 'done' | 'cancelled';
  next: { title: string; target: Target } | null;
};
/** next 생략 = 템플릿 기본. null = 다음 없음. 객체 = 고친 문구·받는 자리. */
export type NextTask = { title: string; target: Target } | null;
export type SentTask = {
  id: string; target: Target; text: string; from: string; done: boolean; doneAt: string | null; doneBy: string | null; createdAt: string;
  fromDeviceId?: string | null; canManage?: boolean; step?: TaskStep; chain?: TaskChain;
  /** 이 할 일을 만든 자리의 역할(다음 할 일 기본 받는 곳) */ fromRole?: Target;
  /** 바로 앞 할 일 */ prevTaskId?: string | null;
  /** 이어진 할 일을 누르면 보이는 한 줄. 마감·승인은 없음 */ trail?: string;
  /** 보낸 목록: 지금 단계와 누가 가지고 있는지 */ hold?: { title: string; who: Target; position: number; total: number };
};
export type WorkflowView = { key: string; name: string; steps: { position: number; title: string; assignee: StepAssignee }[] };
export type Chip = { kind: 'chair'; label: string; chair: string } | { kind: 'word'; label: string; count: number };

/** 처음부터 보이는 기본 진료 낱말(일반 용어) */
export const SEED_WORDS = ['체크', '마취', '발치', '신경치료', '본뜨기', '스케일링', '2차프렙', '임플란트'];
/** 처음부터 쓸 수 있는 '다음 말' 기본값(원장님 2026-10-31 20:52 예시 기반, 고칠 수 있는 기본값) */
export const SEED_NEXT: Record<string, string[]> = {
  '2차프렙': ['스캔', '임프'],
  임플란트: ['체크', '2차수술'],
  발치: ['봉합', '소독'],
};
/** 연관 문구 단계: 첫 말 → 다음 말(앞 1개) → 그다음 말(앞 2개). 3단계까지 */
export const PHRASE_LEVELS = 3;
/**
 * 배운 낱말을 버튼으로 올리는 조건(환자 이름이 버튼이 되지 않게 — 원장님께 약속):
 * 최근 LEARN_WINDOW_DAYS 일 안에 서로 다른 병원 날짜 LEARN_MIN_DAYS 일 이상 쓴 낱말만. 메모 문장은 남기지 않고 낱말별 '쓴 날짜'만 남긴다.
 * LEARN_WINDOW_DAYS 일 동안 안 쓴 낱말은 기록째 지운다.
 */
export const LEARN_MIN_DAYS = 3;
export const LEARN_WINDOW_DAYS = 14;
/** 끝난 '할 일 보내기'는 완료 후 7일 뒤 지움(원장님 2026-10-31 20:31) */
export const TASK_KEEP_DAYS = 7;
/** 기본 체어 이름(원장님 2026-10-31 20:31 '1-7, 수술실') — 원장 설정에서 바꿈 */
export const DEFAULT_CHAIRS = ['1번', '2번', '3번', '4번', '5번', '6번', '7번', '수술실'];
export const CHAIR_LABEL_MAX = 12;
/** PC 종류(원장님 2026-10-31 20:55): 종류마다 첫 화면 칸이 다르다 */
export const PC_KINDS = ['체어', '진료실', '데스크', '기공사', '원장'] as const;
export type PcKind = (typeof PC_KINDS)[number];
/** 포털 0031 todo_setting 'device_kinds' 값 코드 */
export const KIND_CODE: Record<PcKind, 'chair' | 'room' | 'desk' | 'lab' | 'owner'> = { 체어: 'chair', 진료실: 'room', 데스크: 'desk', 기공사: 'lab', 원장: 'owner' };
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 'owner' = 대표원장 (0031 rounds.chair_default_doctor 값) */
export const OWNER_DOCTOR = 'owner';
/**
 * secondDoctorStaffId: 2번째 원장(보존과) staff uuid 또는 null (rounds.second_doctor_staff_id)
 * chairDefaultDoctor: {체어 이름: staff uuid | 'owner'} — 그 체어를 고르면 '추가할 곳'이 그 원장으로 (rounds.chair_default_doctor)
 * 설정 안 staff id 는 DB 가 모양만 본다 → 없는·퇴사 직원 id 는 화면에서 무시.
 */
export type TodoSettings = { chairs: string[]; deviceKinds: Record<string, PcKind>; secondDoctorStaffId: string | null; chairDefaultDoctor: Record<string, string> };
export type SettingsPatch = {
  chairs?: string[] | undefined; deviceKinds?: Record<string, PcKind> | undefined;
  secondDoctorStaffId?: string | null | undefined; chairDefaultDoctor?: Record<string, string> | undefined;
};
/** 예전 설정(labDeviceIds)을 deviceKinds 로 옮긴다 */
export function migrateSettings(raw: Partial<TodoSettings> & { labDeviceIds?: string[] } = {}): TodoSettings {
  const kinds: Record<string, PcKind> = {};
  for (const id of raw.labDeviceIds ?? []) kinds[id] = '기공사';
  for (const [id, k] of Object.entries(raw.deviceKinds ?? {})) if ((PC_KINDS as readonly string[]).includes(k)) kinds[id] = k;
  return {
    chairs: raw.chairs?.length ? [...raw.chairs] : [...DEFAULT_CHAIRS],
    deviceKinds: kinds,
    secondDoctorStaffId: raw.secondDoctorStaffId ?? null,
    chairDefaultDoctor: { ...(raw.chairDefaultDoctor ?? {}) },
  };
}
const DAY_MS = 86_400_000;
export const WORD_CHIPS_MAX = 10;

const seoulDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
/** 병원 날짜 'YYYY-MM-DD' (Asia/Seoul) */
export const clinicDay = (ms: number) => seoulDay.format(new Date(ms));

const chars = (s: string) => Array.from(s).length;

/** 진료 내용에서 배울 낱말: 숫자·체어 표현·한 글자·너무 긴 것은 뺀다 */
export function wordsOf(text: string): string[] {
  return text
    .split(/[\s,.·/–\-()]+/u)
    .map((w) => w.trim())
    .filter((w) => w && chars(w) >= 2 && chars(w) <= 8 && !/^\d+(번|회|개|시|분|일|명|차)?$/.test(w) && !/체어$/.test(w));
}

/** 체어 이름: 1~12자, 앞뒤 공백 없음, 줄바꿈·제어 문자 없음, 가운데 빈칸은 됨(포털 0031 messenger.is_chair_name 과 같음) */
export const CHAIR_NAME_RE = /^\S(.{0,10}\S)?$/u;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/u;
export const isChairName = (s: string) => CHAIR_NAME_RE.test(s) && !CONTROL_RE.test(s);
/** 체어 이름 목록 정리: 앞뒤 공백을 떼고 빈 것·중복을 뺀 뒤, 규칙(1~50개, 이름마다 CHAIR_NAME_RE)에 안 맞으면 null */
export function cleanChairs(raw: string[]): string[] | null {
  const out = [...new Set(raw.map((c) => c.trim()).filter(Boolean))];
  return out.length >= 1 && out.length <= 50 && out.every(isChairName) ? out : null;
}

type MaybePromise<T> = T | Promise<T>;
/** 할 일 저장소 모양. 메모리(TodoStore — 시험·개발)와 DB(PgTodoStore — 포털 0031 표)가 같은 모양 */
export interface TodoRepo {
  getSettings(): MaybePromise<TodoSettings>;
  setSettings(next: SettingsPatch): MaybePromise<TodoSettings>;
  purgeOld(): MaybePromise<number>;
  purgeIfNewDay(): MaybePromise<number>;
  listRounds(): MaybePromise<RoundItem[]>;
  addRound(input: { chair: string | null; text: string; doctorStaffId?: string | null }): MaybePromise<RoundItem>;
  /** 같은 원장 목록(끝나지 않은 줄) 안에서 toIndex 자리로 */
  moveRound(id: string, toIndex: number): MaybePromise<boolean>;
  /** 다른 원장 목록 맨 아래로(toIndex 가 있으면 그 자리로 — 되돌리기) */
  moveRoundToDoctor(id: string, doctorStaffId: string | null, toIndex?: number): MaybePromise<boolean>;
  setRoundDone(id: string, done: boolean): MaybePromise<boolean>;
  /** 귀가 시각 저장(0034 home_at). 없으면 false(메모리 메타만 씀) */
  setRoundHome(id: string, home: boolean): MaybePromise<boolean>;
  /** 2번째 원장 표시 이름(디렉터리). 없거나 못 읽으면 null → 엑셀은 '2번째 원장' */
  staffDisplayName(id: string): MaybePromise<string | null>;
  /** 줄 내용(진료 메모) 고치기 — 모든 PC(2026-11-04) */
  setRoundText(id: string, text: string): MaybePromise<boolean>;
  removeRound(id: string): MaybePromise<boolean>;
  chips(): MaybePromise<Chip[]>;
  removeChip(word: string): MaybePromise<void>;
  nextWords(after: string[]): MaybePromise<{ level: number; words: string[] }>;
  /** fromDeviceId: 보낸 기기(0031 todo_task.from_device_id) — 보낸 것 짝 맞추기는 기기로, 없으면 이름으로 */
  workflows(): MaybePromise<{ available: boolean; items: WorkflowView[] }>;
  sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; requesterTarget?: Target; workflowKey?: null }): MaybePromise<SentTask>;
  sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; requesterTarget?: Target; workflowKey: string }): MaybePromise<SentTask | 'unknown_workflow' | 'workflow_off'>;
  listTasks(me: { target: Target; from: string; deviceId?: string | null; owner?: boolean }): MaybePromise<{ all: SentTask[]; received: SentTask[]; sent: SentTask[] }>;
  setTaskDone(id: string, done: boolean, by: string, me: Target, next?: NextTask, note?: string): MaybePromise<'ok' | 'not_found' | 'not_target' | 'next_done'>;
  /** 보낸 기기 또는 원장만. 본문만 고침 */
  setTaskText(id: string, text: string, who: { deviceId: string | null; owner: boolean }): MaybePromise<'ok' | 'not_found' | 'forbidden'>;
  /** 보낸 기기 또는 원장만. 하드 삭제 */
  removeTask(id: string, who: { deviceId: string | null; owner: boolean }): MaybePromise<'ok' | 'not_found' | 'forbidden'>;
}

/** 자주 쓰는 낱말 버튼 순위. learned = 낱말 → 최근 14일 안에 쓴 서로 다른 날 수(3일 이상만 버튼) */
export function rankWordChips(learned: Map<string, number>, hidden: Set<string>): Chip[] {
  const words = new Map<string, number>();
  for (const w of SEED_WORDS) words.set(w, 0);
  for (const [w, n] of learned) if (n >= LEARN_MIN_DAYS) words.set(w, n);
  return [...words]
    .filter(([w]) => !hidden.has(w))
    .sort((a, b) => b[1] - a[1] || SEED_WORDS.indexOf(a[0]) - SEED_WORDS.indexOf(b[0]))
    .slice(0, WORD_CHIPS_MAX)
    .map(([label, count]): Chip => ({ kind: 'word', label, count }));
}

/**
 * 연관 문구(낱말 순서 × 쓴 병원 날짜). 메모 문장은 없음.
 * 키 'prev2\tprev1\tword'(prev2 는 빈 칸일 수 있음) → 쓴 날짜들.
 * 메모리 저장소가 쓰고, DB 저장소는 todo_phrase_day 에서 읽은 줄을 add() 로 담아 같은 순위 규칙을 쓴다.
 */
export class PhraseMemory {
  private days = new Map<string, Set<string>>();
  /** 낱말 차례(지운 낱말에서 끊긴 한 묶음)를 그날 날짜로 남긴다 */
  stampRun(run: string[], day: string) {
    const stamp = (k: string) => this.days.set(k, (this.days.get(k) ?? new Set<string>()).add(day));
    for (let i = 1; i < run.length; i++) {
      stamp(`\t${run[i - 1]}\t${run[i]}`);
      if (i >= 2) stamp(`${run[i - 2]}\t${run[i - 1]}\t${run[i]}`);
    }
  }
  /** 한 줄(p2 없으면 '') × 날짜 */
  add(p2: string, p1: string, word: string, day: string) {
    const k = `${p2}\t${p1}\t${word}`;
    this.days.set(k, (this.days.get(k) ?? new Set<string>()).add(day));
  }
  purgeBefore(oldest: string) {
    for (const [k, days] of this.days) {
      for (const d of days) if (d < oldest) days.delete(d);
      if (days.size === 0) this.days.delete(k);
    }
  }
  removeWord(word: string) {
    for (const k of this.days.keys()) if (k.split('\t').includes(word)) this.days.delete(k);
  }
  /** p2 → p1 다음에 온 말(3일 이상) → 날 수. p2 = '' 이면 앞 1개만 본다 */
  learned(p2: string, p1: string, hidden: Set<string>): Map<string, number> {
    const out = new Map<string, number>();
    for (const [k, days] of this.days) {
      const [a, b, w] = k.split('\t') as [string, string, string];
      if (a === p2 && b === p1 && days.size >= LEARN_MIN_DAYS && !hidden.has(w)) out.set(w, days.size);
    }
    return out;
  }
}

/** 연관 문구 추천(메모리·DB 공통): 앞 2개 뒤 → 없으면 앞 1개 뒤(+기본값) → 없으면 일반 자주 쓰는 말 */
export function rankNextWords(after: string[], hidden: Set<string>, phrases: PhraseMemory, top: string[]): { level: number; words: string[] } {
  const seq = after.filter((w) => w && !hidden.has(w)).slice(-(PHRASE_LEVELS - 1));
  if (seq.length === 0 || after.length >= PHRASE_LEVELS) return { level: 1, words: top };
  const rank = (m: Map<string, number>, seeds: string[] = []) => {
    for (const w of seeds) if (!m.has(w) && !hidden.has(w)) m.set(w, 0);
    return [...m].sort((x, y) => y[1] - x[1] || seeds.indexOf(x[0]) - seeds.indexOf(y[0])).slice(0, WORD_CHIPS_MAX).map(([w]) => w);
  };
  const p1 = seq[seq.length - 1]!;
  if (seq.length === 2) {
    const tri = rank(phrases.learned(seq[0]!, p1, hidden));
    if (tri.length) return { level: 3, words: tri };
  }
  const bi = rank(phrases.learned('', p1, hidden), SEED_NEXT[p1] ?? []);
  if (bi.length) return { level: seq.length + 1, words: bi };
  return { level: 1, words: top };
}

/** 진료 내용 → 배울 낱말 묶음들(지운 낱말에서 끊는다) */
export function wordRuns(text: string, hidden: Set<string>): string[][] {
  const runs: string[][] = [[]];
  for (const w of wordsOf(text)) {
    if (hidden.has(w)) runs.push([]);
    else runs[runs.length - 1]!.push(w);
  }
  return runs.filter((r) => r.length);
}

export const dayMinusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY_MS).toISOString().slice(0, 10);

// ── 접수 → 원장 동선 (원장님 2026-10-31 21:31 흐름, 22:24 전체 이름·환자 누르고 체어) ──────────
/** 환자 이름 1~20자, 메모 60자까지 (포털 요청서 db/dev/m4-reception-portal-request.md) */
export const PATIENT_NAME_MAX = 20;
export const RECEPTION_NOTE_MAX = 60;
export type ReceptionItem = { id: string; patientName: string; note: string; createdAt: string };
export type AssignResult = { ok: true; item: RoundItem } | { ok: false; reason: 'not_found' | 'already_assigned' };
/** 배정한 줄의 진료 내용: 메모가 없으면 '접수' (round_item.text 는 1자 이상) */
export const roundTextOf = (note: string) => note.trim() || '접수';
/**
 * 접수 대기 저장소. 메모리(TodoStore)와 DB(PgTodoStore — 포털에 표가 생기기 전에는 available()=false 로 기능을 숨김).
 * 환자 이름 칸은 낱말·연관 문구 학습에 절대 넣지 않는다(메모만 배움). 서버 로그에 이름을 남기지 않는다.
 */
export interface ReceptionRepo {
  receptionAvailable(): MaybePromise<boolean>;
  listReception(): MaybePromise<ReceptionItem[]>;
  addReception(input: { patientName: string; note: string; deviceId: string | null }): MaybePromise<ReceptionItem>;
  /** 한 번에: 원장 동선 맨 아래 줄 만들기 + 접수 줄 배정 표시. 이미 배정됐으면 already_assigned */
  assignReception(id: string, input: { chair: string; doctorStaffId: string | null; deviceId: string | null }): MaybePromise<AssignResult>;
  /** 되돌리기: 동선 줄 지우고 다시 대기로 */
  unassignReception(id: string): MaybePromise<boolean>;
  removeReception(id: string): MaybePromise<boolean>;
}

/** 화면 표시만. 원문은 그대로. '~해주세요'·'~하기'면 '완료', 아니면 '·완료'. */
export function doneLabel(text: string): string {
  const t = text.trim();
  const m = /^(.*?)(?:해주세요|하기)\s*$/.exec(t);
  if (m?.[1]?.trim()) return `${m[1].trim()} 완료`;
  return `${t}·완료`;
}

/** 연결 할 일 기본 3개. '등록'은 시작(할 일 한 줄)이고, 화면 단계는 그 다음부터 1/n. */
export const WORKFLOW_TEMPLATES: { key: string; name: string; steps: { position: number; title: string; assignee: StepAssignee; notifyRequester: boolean }[] }[] = [
  { key: 'supply-order', name: '재료 주문', steps: [
    { position: 1, title: '주문하기', assignee: '원장', notifyRequester: false },
    { position: 2, title: '수령확인하기', assignee: 'requester', notifyRequester: true },
  ] },
  { key: 'lab-order', name: '기공 의뢰', steps: [
    { position: 1, title: '기공물 준비', assignee: '기공사', notifyRequester: false },
    { position: 2, title: '도착, 장착 준비', assignee: 'requester', notifyRequester: true },
  ] },
  { key: 'repair', name: '수리 요청', steps: [
    { position: 1, title: '처리', assignee: '원장', notifyRequester: false },
    { position: 2, title: '수리 완료 확인', assignee: 'requester', notifyRequester: true },
  ] },
];

type StepEvent = { position: number; title: string; who: Target; by: string; at: string; note: string };
type RunRec = {
  id: string; key: string; name: string; note: string; requesterTarget: Target; startedBy: string | null; from: string;
  status: 'running' | 'done'; current: number; events: StepEvent[];
};

export class TodoStore implements TodoRepo, ReceptionRepo {
  private day: string;
  private rounds: (RoundItem & { day: string })[] = [];
  private tasks: SentTask[] = [];
  private reception: (ReceptionItem & { day: string; assignedRoundId: string | null; assignedAt: string | null; createdBy: string | null; assignedBy: string | null })[] = [];
  /** 낱말 → 쓴 병원 날짜들(최근 14일만). 메모 문장은 없음 */
  private wordDays = new Map<string, Set<string>>();
  /** 연관 문구: 'prev2\tprev1\tword'(prev2 는 빈 칸일 수 있음) → 쓴 병원 날짜들. 메모 문장은 없음 */
  private phrases = new PhraseMemory();
  private hidden = new Set<string>();
  private settings: TodoSettings;

  constructor(private readonly opts: { settings?: Partial<TodoSettings> & { labDeviceIds?: string[] }; now?: () => number; doctorNames?: Record<string, string>; workflows?: boolean } = {}) {
    this.day = clinicDay(this.now());
    this.settings = migrateSettings(opts.settings);
  }

  getSettings(): TodoSettings {
    return { ...this.settings, chairs: [...this.settings.chairs], deviceKinds: { ...this.settings.deviceKinds } };
  }

  setSettings(next: SettingsPatch): TodoSettings {
    if (next.secondDoctorStaffId !== undefined) this.settings.secondDoctorStaffId = next.secondDoctorStaffId;
    if (next.chairDefaultDoctor) this.settings.chairDefaultDoctor = { ...next.chairDefaultDoctor };
    if (next.chairs) {
      const chairs = cleanChairs(next.chairs);
      if (!chairs) throw new RangeError('bad_chairs');
      this.settings.chairs = chairs;
    }
    if (next.deviceKinds) this.settings.deviceKinds = { ...next.deviceKinds };
    return this.getSettings();
  }

  /** 오래된 기록 지우기: 완료 7일 지난 할 일, 14일 안 쓴 낱말 날짜 */
  purgeOld(): number {
    const now = this.now();
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((t) => !(t.done && t.doneAt && now - Date.parse(t.doneAt) >= TASK_KEEP_DAYS * DAY_MS));
    const oldest = dayMinusDays(clinicDay(now), LEARN_WINDOW_DAYS - 1);
    for (const [w, days] of this.wordDays) {
      for (const d of days) if (d < oldest) days.delete(d);
      if (days.size === 0) this.wordDays.delete(w);
    }
    this.phrases.purgeBefore(oldest);
    return before - this.tasks.length;
  }

  private now() {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  /** 날짜가 바뀌었으면 원장 동선을 모두 지운다. 지운 건수를 돌려준다(주기 작업과 읽기 때 모두 부름) */
  purgeIfNewDay(): number {
    const today = clinicDay(this.now());
    if (today === this.day && this.rounds.every((r) => r.day === today)) return 0;
    const before = this.rounds.length;
    this.rounds = this.rounds.filter((r) => r.day === today);
    this.reception = this.reception.filter((r) => r.day === today);
    this.day = today;
    return before - this.rounds.length;
  }

  listRounds(): RoundItem[] {
    this.purgeIfNewDay();
    // 끝난 줄은 아래로, 나머지는 정한 순서 그대로
    const open = this.rounds.filter((r) => !r.done);
    const done = this.rounds.filter((r) => r.done);
    return [...open, ...done].map(({ day: _d, ...r }) => {
      const rec = r.receptionId ? this.reception.find((x) => x.id === r.receptionId) : undefined;
      return rec ? { ...r, patientName: rec.patientName ?? null, receptionAt: rec.createdAt } : r;
    });
  }

  addRound(input: { chair: string | null; text: string; doctorStaffId?: string | null }): RoundItem {
    this.purgeIfNewDay();
    const item = { id: randomUUID(), chair: input.chair, text: input.text, done: false, createdAt: new Date(this.now()).toISOString(), doctorStaffId: input.doctorStaffId ?? null, day: this.day };
    this.rounds = [...this.rounds.filter((r) => !r.done), item, ...this.rounds.filter((r) => r.done)];
    this.learn(input.text);
    return this.listRounds().find((r) => r.id === item.id)!;
  }

  /** 낱말·연관 문구 배우기. 지운 낱말은 배우지 않고, 연관 문구도 그 자리에서 끊는다. 환자 이름은 절대 넣지 않는다 */
  private learn(text: string) {
    for (const run of wordRuns(text, this.hidden)) {
      for (const w of run) this.wordDays.set(w, (this.wordDays.get(w) ?? new Set<string>()).add(this.day));
      this.phrases.stampRun(run, this.day);
    }
  }

  /** 끝나지 않은 줄 안에서 toIndex 자리로 옮긴다 */
  moveRound(id: string, toIndex: number): boolean {
    this.purgeIfNewDay();
    const open = this.rounds.filter((r) => !r.done);
    const me = open.find((r) => r.id === id);
    if (!me) return false;
    // 같은 원장 줄들이 놓인 자리(slot)는 그대로 두고 그 안에서만 순서를 바꾼다
    const slots = open.flatMap((r, i) => (r.doctorStaffId === me.doctorStaffId ? [i] : []));
    const mine = slots.map((i) => open[i]!).filter((r) => r.id !== id);
    mine.splice(Math.max(0, Math.min(toIndex, mine.length)), 0, me);
    slots.forEach((slot, k) => (open[slot] = mine[k]!));
    this.rounds = [...open, ...this.rounds.filter((r) => r.done)];
    return true;
  }

  moveRoundToDoctor(id: string, doctorStaffId: string | null, toIndex?: number): boolean {
    this.purgeIfNewDay();
    const r = this.rounds.find((x) => x.id === id);
    if (!r) return false;
    r.doctorStaffId = doctorStaffId;
    if (!r.done) this.rounds = [...this.rounds.filter((x) => !x.done && x.id !== id), r, ...this.rounds.filter((x) => x.done)];
    if (toIndex !== undefined && !r.done) this.moveRound(id, toIndex);
    return true;
  }

  setRoundDone(id: string, done: boolean): boolean {
    const r = this.rounds.find((x) => x.id === id);
    if (!r) return false;
    r.done = done;
    r.doneAt = done ? new Date(this.now()).toISOString() : null;
    if (!done) {
      r.homeAt = null;
      // 되돌린 줄은 끝나지 않은 줄 맨 아래로
      this.rounds = [...this.rounds.filter((x) => !x.done && x.id !== id), r, ...this.rounds.filter((x) => x.done)];
    }
    return true;
  }

  setRoundHome(id: string, home: boolean): boolean {
    const r = this.rounds.find((x) => x.id === id);
    if (!r) return false;
    if (home && !r.done) return false;
    r.homeAt = home ? new Date(this.now()).toISOString() : null;
    return true;
  }

  staffDisplayName(id: string): string | null {
    return this.opts.doctorNames?.[id] ?? null;
  }

  setRoundText(id: string, text: string): boolean {
    const r = this.rounds.find((x) => x.id === id);
    if (!r) return false;
    r.text = text;
    return true;
  }

  removeRound(id: string): boolean {
    const n = this.rounds.length;
    this.rounds = this.rounds.filter((r) => r.id !== id);
    return this.rounds.length < n;
  }

  chips(): Chip[] {
    this.purgeOld();
    const chairs: Chip[] = this.settings.chairs.map((c) => ({ kind: 'chair', label: c, chair: c }));
    const learned = new Map([...this.wordDays].map(([w, d]) => [w, d.size] as [string, number]));
    const ranked = rankWordChips(learned, this.hidden);
    return [...chairs, ...ranked];
  }

  /** 버튼 지우기(×·길게 누르기). 날짜 기록과 그 낱말이 든 연관 문구도 지운다 */
  removeChip(word: string) {
    this.hidden.add(word);
    this.wordDays.delete(word);
    this.phrases.removeWord(word);
  }

  /**
   * 연관 문구 추천. after = 지금까지 누른 말(최대 2개 사용).
   * 앞 2개 뒤에 온 말(3일 이상) → 없으면 앞 1개 뒤(3일 이상 + 기본값) → 없으면 일반 자주 쓰는 말.
   */
  nextWords(after: string[]): { level: number; words: string[] } {
    this.purgeOld();
    const top = this.chips().filter((c) => c.kind === 'word').map((c) => c.label);
    return rankNextWords(after, this.hidden, this.phrases, top);
  }

  private taskDevice = new Map<string, string>();
  private runs = new Map<string, RunRec>();
  private taskRun = new Map<string, string>();
  workflows(): { available: boolean; items: WorkflowView[] } {
    if (this.opts.workflows === false) return { available: false, items: [] };
    return { available: true, items: WORKFLOW_TEMPLATES.map((w) => ({ key: w.key, name: w.name, steps: w.steps.map((s) => ({ position: s.position, title: s.title, assignee: s.assignee })) })) };
  }
  private whoOf(run: RunRec, assignee: StepAssignee): Target {
    return assignee === 'requester' ? run.requesterTarget : assignee;
  }
  private template(run: RunRec) {
    return WORKFLOW_TEMPLATES.find((w) => w.key === run.key);
  }
  private chainOf(run: RunRec): TaskChain {
    const wf = this.template(run);
    const steps = wf?.steps ?? [];
    const request = run.events.find((e) => e.position === 0);
    const view: ChainStep[] = [
      { position: 0, title: '요청', who: run.requesterTarget, state: 'done', at: request?.at ?? null, by: request?.by ?? run.from, note: request?.note ?? run.note },
      ...steps.map((s): ChainStep => {
        const who = this.whoOf(run, s.assignee);
        const ev = run.events.find((e) => e.position === s.position);
        const state: ChainStep['state'] = ev ? 'done' : run.status === 'running' && run.current === s.position ? 'now' : 'wait';
        return { position: s.position, title: s.title, who, state, at: ev?.at ?? null, by: ev?.by ?? null, note: ev?.note ?? '' };
      }),
    ];
    return { key: run.key, name: run.name, steps: view };
  }
  private paint(t: SentTask): SentTask {
    const runId = this.taskRun.get(t.id);
    const run = runId ? this.runs.get(runId) : undefined;
    if (!run) return t;
    const chain = this.chainOf(run);
    const now = chain.steps.find((s) => s.state === 'now');
    const step: TaskStep | undefined = now
      ? { position: now.position, total: chain.steps.filter((s) => s.position > 0).length, note: run.note, workflowName: run.name, workflowKey: run.key, runStatus: run.status, next: null }
      : undefined;
    return { ...t, chain, ...(step ? { step } : {}) };
  }
  sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; requesterTarget?: Target; workflowKey?: null }): SentTask;
  sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; requesterTarget?: Target; workflowKey: string }): SentTask | 'unknown_workflow' | 'workflow_off';
  sendTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; workflowKey?: string | null; requesterTarget?: Target }): SentTask | 'unknown_workflow' | 'workflow_off' {
    if (input.workflowKey) {
      if (this.opts.workflows === false) return 'workflow_off';
      const wf = WORKFLOW_TEMPLATES.find((w) => w.key === input.workflowKey && w.steps.length);
      if (!wf) return 'unknown_workflow';
      const first = wf.steps[0]!;
      const requester = input.requesterTarget && input.requesterTarget !== '전체' ? input.requesterTarget : input.target;
      const target: Target = first.assignee === 'requester' ? requester : first.assignee;
      const t = this.insertTask({ target, text: input.text || wf.name, from: input.from, fromDeviceId: input.fromDeviceId ?? null, ...(requester ? { fromRole: requester } : {}) });
      const run: RunRec = {
        id: randomUUID(), key: wf.key, name: wf.name, note: input.text, requesterTarget: requester, startedBy: input.fromDeviceId ?? null,
        from: input.from, status: 'running', current: first.position,
        events: [{ position: 0, title: '요청', who: requester, by: input.from, at: t.createdAt, note: input.text }],
      };
      this.runs.set(run.id, run);
      this.taskRun.set(t.id, run.id);
      return this.paint(t);
    }
    return this.insertTask({ target: input.target, text: input.text, from: input.from, fromDeviceId: input.fromDeviceId ?? null, ...(input.requesterTarget ? { fromRole: input.requesterTarget } : {}) });
  }
  private insertTask(input: { target: Target; text: string; from: string; fromDeviceId?: string | null; fromRole?: Target; prevTaskId?: string | null }): SentTask {
    const t: SentTask = {
      id: randomUUID(), target: input.target, text: input.text, from: input.from, done: false, doneAt: null, doneBy: null,
      createdAt: new Date(this.now()).toISOString(),
      ...(input.fromRole ? { fromRole: input.fromRole } : {}),
      ...(input.prevTaskId ? { prevTaskId: input.prevTaskId } : {}),
    };
    this.tasks.unshift(t);
    if (input.fromDeviceId) this.taskDevice.set(t.id, input.fromDeviceId);
    return t;
  }

  /** received: 내 역할로 온 것, sent: 이 자리에서 보낸 것 */
  /** all: '전체' 할 일, received: 내 역할로 온 것, sent: 이 자리에서 보낸 것 */
  listTasks(me: { target: Target; from: string; deviceId?: string | null; owner?: boolean }): { all: SentTask[]; received: SentTask[]; sent: SentTask[] } {
    this.purgeOld();
    const enrich = (t: SentTask): SentTask => {
      const fromDeviceId = this.taskDevice.get(t.id) ?? null;
      const canManage = !!me.owner || (!!me.deviceId && fromDeviceId === me.deviceId);
      return this.paint({ ...t, fromDeviceId, canManage });
    };
    const extra: SentTask[] = [];
    for (const t of this.tasks) {
      const runId = this.taskRun.get(t.id);
      const run = runId ? this.runs.get(runId) : undefined;
      if (!run) continue;
      const wf = this.template(run);
      const seats = new Set<Target>([run.requesterTarget, t.target]);
      for (const s of wf?.steps ?? []) seats.add(this.whoOf(run, s.assignee));
      if (me.owner || seats.has(me.target)) extra.push(t);
    }
    const sentIds = new Set(this.tasks.filter((t) => (this.taskDevice.has(t.id) ? this.taskDevice.get(t.id) === me.deviceId : t.from === me.from)).map((t) => t.id));
    for (const t of extra) if (!sentIds.has(t.id) && t.target !== me.target) sentIds.add(t.id);
    return {
      all: this.tasks.filter((t) => t.target === '전체').map(enrich),
      received: this.tasks.filter((t) => t.target === me.target).map(enrich),
      sent: this.tasks.filter((t) => sentIds.has(t.id)).map(enrich),
    };
  }

  setTaskDone(id: string, done: boolean, by: string, me: Target, next?: NextTask, note?: string): 'ok' | 'not_found' | 'not_target' | 'next_done' {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return 'not_found';
    const runId = this.taskRun.get(id);
    const run = runId ? this.runs.get(runId) : undefined;
    if (run && run.status === 'running' && t.target !== me && t.target !== '전체') return 'not_target';
    if (!run && t.target !== me && t.target !== '전체') return 'not_target';
    if (run) {
      const wf = this.template(run);
      const steps = wf?.steps ?? [];
      const latest = [...run.events].filter((e) => e.position > 0).sort((a, b) => b.position - a.position)[0];
      if (!done) {
        if (!latest) return 'ok';
        if (latest.who !== me && latest.who !== '전체') return 'next_done';
        run.events = run.events.filter((e) => e !== latest);
        run.current = latest.position;
        run.status = 'running';
        t.done = false;
        t.doneAt = null;
        t.doneBy = null;
        t.target = latest.who;
        return 'ok';
      }
      if (t.done || run.status === 'done') return 'ok';
      const cur = steps.find((s) => s.position === run.current);
      if (!cur) return 'ok';
      const who = this.whoOf(run, cur.assignee);
      run.events.push({ position: cur.position, title: cur.title, who, by, at: new Date(this.now()).toISOString(), note: (note ?? '').slice(0, 60) });
      const nxt = steps.find((s) => s.position === cur.position + 1);
      if (!nxt) {
        run.status = 'done';
        t.done = true;
        t.doneAt = new Date(this.now()).toISOString();
        t.doneBy = by;
        return 'ok';
      }
      t.target = this.whoOf(run, nxt.assignee);
      run.current = nxt.position;
      return 'ok';
    }
    if (done) {
      if (t.done) return 'ok';
      t.done = true;
      t.doneAt = new Date(this.now()).toISOString();
      t.doneBy = by;
      if (next) {
        const fromRole = t.fromRole;
        this.insertTask({ target: next.target, text: next.title, from: t.from, fromDeviceId: this.taskDevice.get(id) ?? null, prevTaskId: t.id, ...(fromRole ? { fromRole } : {}) });
      }
      return 'ok';
    }
    t.done = false;
    t.doneAt = null;
    t.doneBy = null;
    return 'ok';
  }

  private taskOwner(id: string, who: { deviceId: string | null; owner: boolean }): 'ok' | 'not_found' | 'forbidden' {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return 'not_found';
    if (who.owner) return 'ok';
    const dev = this.taskDevice.get(id);
    if (who.deviceId && dev && who.deviceId === dev) return 'ok';
    return 'forbidden';
  }

  setTaskText(id: string, text: string, who: { deviceId: string | null; owner: boolean }): 'ok' | 'not_found' | 'forbidden' {
    const gate = this.taskOwner(id, who);
    if (gate !== 'ok') return gate;
    const t = this.tasks.find((x) => x.id === id)!;
    t.text = text;
    return 'ok';
  }

  removeTask(id: string, who: { deviceId: string | null; owner: boolean }): 'ok' | 'not_found' | 'forbidden' {
    const gate = this.taskOwner(id, who);
    if (gate !== 'ok') return gate;
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this.taskDevice.delete(id);
    return 'ok';
  }

  receptionAvailable() {
    return true;
  }

  listReception(): ReceptionItem[] {
    this.purgeIfNewDay();
    return this.reception.filter((r) => !r.assignedRoundId).map(({ id, patientName, note, createdAt }) => ({ id, patientName, note, createdAt }));
  }

  addReception(input: { patientName: string; note: string; deviceId: string | null }): ReceptionItem {
    this.purgeIfNewDay();
    // 메모(note)만 배운다. 환자 이름 칸은 학습에 넣지 않는다(원장님 2026-10-31 22:24)
    this.learn(input.note);
    const r = { id: randomUUID(), patientName: input.patientName, note: input.note, createdAt: new Date(this.now()).toISOString(), day: this.day, assignedRoundId: null, assignedAt: null, createdBy: input.deviceId, assignedBy: null };
    this.reception.push(r);
    return { id: r.id, patientName: r.patientName, note: r.note, createdAt: r.createdAt };
  }

  assignReception(id: string, input: { chair: string; doctorStaffId: string | null; deviceId: string | null }): AssignResult {
    this.purgeIfNewDay();
    const r = this.reception.find((x) => x.id === id);
    if (!r) return { ok: false, reason: 'not_found' };
    if (r.assignedRoundId) return { ok: false, reason: 'already_assigned' };
    // 메모는 접수 때 이미 배웠으므로 addRound(배우기 포함)를 쓰지 않고 바로 맨 아래에 넣는다
    const item = { id: randomUUID(), chair: input.chair, text: roundTextOf(r.note), done: false, createdAt: new Date(this.now()).toISOString(), doctorStaffId: input.doctorStaffId, receptionId: r.id, day: this.day };
    this.rounds = [...this.rounds.filter((x) => !x.done), item, ...this.rounds.filter((x) => x.done)];
    r.assignedRoundId = item.id;
    r.assignedAt = item.createdAt;
    r.assignedBy = input.deviceId;
    return { ok: true, item: this.listRounds().find((x) => x.id === item.id)! };
  }

  unassignReception(id: string): boolean {
    const r = this.reception.find((x) => x.id === id);
    if (!r || !r.assignedRoundId) return false;
    this.rounds = this.rounds.filter((x) => x.id !== r.assignedRoundId);
    r.assignedRoundId = null;
    r.assignedAt = null;
    r.assignedBy = null;
    return true;
  }

  removeReception(id: string): boolean {
    const n = this.reception.length;
    this.reception = this.reception.filter((x) => !(x.id === id && !x.assignedRoundId));
    return this.reception.length < n;
  }
}
