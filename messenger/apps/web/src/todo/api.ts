import { ApiError, call } from '../chat/api';

export type RoundItem = { id: string; chair: string | null; text: string; done: boolean; createdAt: string; /** null = 대표원장 */ doctorStaffId: string | null; /** 접수에서 온 줄: 이름은 접수 줄에서 읽음 */ receptionId?: string | null; patientName?: string | null; chartNo?: string | null;
  /** 그날 상태(서버 메모리, 2026-11-03) */ waiting?: boolean; waitReason?: string | null; assistant?: Assistant | null };
export type Assistant = { staffId: string; name: string };
/** 담당 어시 목록에서 뺄 staff_id. fixed = 서버 설정(env), chosen = 원장이 고름, editable = 저장 가능(포털 키 있음) */
export type AssistantExclude = { exclude: string[]; fixed: string[]; chosen: string[]; editable: boolean };
/** 접수 대기 카드(이름 + 메모만) */
export type ReceptionItem = { id: string; patientName: string; note: string; createdAt: string; chartNo?: string };
export const PATIENT_NAME_MAX = 20;
export const RECEPTION_KINDS: readonly string[] = ['진료실', '체어', '원장', '데스크'];
export type Chip = { kind: 'chair'; label: string; chair: string } | { kind: 'word'; label: string; count: number };
export const TARGETS = ['전체', '원장', '기공사', '데스크', '진료실'] as const;
export type Target = (typeof TARGETS)[number];
export type SentTask = {
  id: string; target: Target; text: string; from: string; done: boolean; doneAt: string | null; doneBy: string | null; createdAt: string;
  fromDeviceId?: string | null; canManage?: boolean; fromRole?: Target; prevTaskId?: string | null; trail?: string;
  chain?: { key: string; name: string; steps: { position: number; title: string; who: Target; state: 'done' | 'now' | 'wait'; at: string | null; by: string | null; note: string }[] };
  step?: { position: number; total: number; note: string; workflowName: string; workflowKey: string; next: { title: string; target: Target } | null };
  hold?: { title: string; who: Target; position: number; total: number };
};
export type WorkflowItem = { key: string; name: string; steps: { position: number; title: string; assignee: string }[] };
export const TODO_TEXT_MAX = 60;
export type TaskLists = { me: Target; all: SentTask[]; received: SentTask[]; sent: SentTask[] };
export const PC_KINDS = ['체어', '진료실', '데스크', '기공사', '원장'] as const;
export type PcKind = (typeof PC_KINDS)[number];
/** secondDoctorStaffId: 2번째(보존과) 원장 staff id, chairDefaultDoctor: {체어: staff id | 'owner'} */
export type TodoSettings = { chairs: string[]; deviceKinds: Record<string, PcKind>; secondDoctorStaffId: string | null; chairDefaultDoctor: Record<string, string> };
export type DeviceOption = { deviceId: string; location: string; purpose: string };

export const todoApi = {
  rounds: () => call<{ items: RoundItem[] }>('GET', '/todo/rounds').then((r) => r.items),
  addRound: (chair: string | null, text: string, doctorStaffId: string | null = null) => call<{ item: RoundItem }>('POST', '/todo/rounds', { body: { chair, text, doctorStaffId } }),
  /** 다른 원장 목록으로(기본 맨 아래). 되돌리기는 원래 원장·자리(toIndex)로 다시 */
  toDoctor: (id: string, doctorStaffId: string | null, toIndex?: number) =>
    call<{ items: RoundItem[] }>('POST', `/todo/rounds/${id}/doctor`, { body: toIndex === undefined ? { doctorStaffId } : { doctorStaffId, toIndex } }).then((r) => r.items),
  move: (id: string, toIndex: number) => call<{ items: RoundItem[] }>('POST', `/todo/rounds/${id}/move`, { body: { toIndex } }).then((r) => r.items),
  done: (id: string, done: boolean) => call<{ items: RoundItem[] }>('POST', `/todo/rounds/${id}/done`, { body: { done } }).then((r) => r.items),
  setText: (id: string, text: string) => call<{ items: RoundItem[] }>('POST', `/todo/rounds/${id}/text`, { body: { text } }).then((r) => r.items),
  remove: (id: string) => call<{ items: RoundItem[] }>('DELETE', `/todo/rounds/${id}`).then((r) => r.items),
  chips: () => call<{ chips: Chip[] }>('GET', '/todo/chips').then((r) => r.chips),
  next: (after: string[]) => call<{ level: number; words: string[] }>('GET', `/todo/chips/next?after=${encodeURIComponent(after.join(','))}`),
  removeChip: (w: string) => call<{ chips: Chip[] }>('DELETE', `/todo/chips/${encodeURIComponent(w)}`).then((r) => r.chips),
  tasks: () => call<TaskLists>('GET', '/todo/tasks'),
  send: (target: Target, text: string, workflowKey?: string) => call<{ task: SentTask }>('POST', '/todo/tasks', { body: workflowKey ? { target, text, workflowKey } : { target, text } }),
  workflows: () => call<{ available: boolean; items: WorkflowItem[] }>('GET', '/todo/workflows'),
  kind: () => call<{ kind: PcKind }>('GET', '/todo/kind').then((r) => r.kind),
  settings: () => call<{ settings: TodoSettings; canEdit: boolean; myDoctor: string | null }>('GET', '/todo/settings'),
  devices: () => call<{ devices: DeviceOption[] }>('GET', '/todo/settings/devices').then((r) => r.devices),
  saveSettings: (s: Partial<TodoSettings>) => call<{ settings: TodoSettings }>('PUT', '/todo/settings', { body: s }).then((r) => r.settings),
  // 접수 대기 → 체어 배정 (원장님 2026-10-31 21:31 · 22:24)
  reception: () => call<{ available: boolean; items: ReceptionItem[] }>('GET', '/reception'),
  /** 이름은 /reception 으로만 보낸다(낱말 학습 경로에 넣지 않음) */
  addReception: (patientName: string, note: string) => call<{ item: ReceptionItem }>('POST', '/reception', { body: { patientName, note } }),
  assign: (id: string, chair: string, doctorStaffId: string | null, assistant: Assistant | null = null) =>
    call<{ item: RoundItem }>('POST', `/reception/${id}/assign`, { body: assistant ? { chair, doctorStaffId, assistant } : { chair, doctorStaffId } }),
  wait: (id: string, waiting: boolean, reason: string | null = null) => call<{ items: RoundItem[] }>('POST', `/todo/rounds/${id}/wait`, { body: { waiting, reason } }).then((r) => r.items),
  setAssistant: (id: string, assistant: Assistant | null) => call<{ items: RoundItem[] }>('POST', `/todo/rounds/${id}/assistant`, { body: { assistant } }).then((r) => r.items),
  home: (id: string, home: boolean) => call<{ items: RoundItem[] }>('POST', `/todo/rounds/${id}/home`, { body: { home } }).then((r) => r.items),
  waitReasons: () => call<{ reasons: string[]; defaults: string[] }>('GET', '/todo/wait-reasons'),
  removeWaitReason: (r: string) => call<{ reasons: string[]; defaults: string[] }>('DELETE', `/todo/wait-reasons/${encodeURIComponent(r)}`),
  assistants: () => call<AssistantExclude>('GET', '/todo/assistants'),
  saveAssistantExclude: (staffIds: string[]) => call<AssistantExclude>('PUT', '/todo/assistants/exclude', { body: { staffIds } }),
  unassign: (id: string) => call<{ ok: true }>('DELETE', `/reception/${id}/assign`),
  removeReception: (id: string) => call<{ ok: true }>('DELETE', `/reception/${id}`),
  /** next 생략 = 연결 할 일은 템플릿 차례. note 는 이번 단계 메모. */
  taskDone: (id: string, done: boolean, next?: { title: string; target: Target } | null, note?: string) => {
    const body: { done: boolean; next?: { title: string; target: Target } | null; note?: string } = { done };
    if (next !== undefined) body.next = next;
    if (note) body.note = note;
    return call<{ ok: true }>('POST', `/todo/tasks/${id}/done`, { body });
  },
  setTaskText: (id: string, text: string) => call<{ ok: true }>('POST', `/todo/tasks/${id}/text`, { body: { text } }),
  removeTask: (id: string) => call<{ ok: true }>('DELETE', `/todo/tasks/${id}`),
  todayLeave: () => call<{ items: { name: string; unit: 'full' | 'half_am' | 'half_pm'; compensatory?: true }[]; line: string | null }>('GET', '/todo/today-leave'),
  downloadTodayExport: async () => {
    const res = await fetch('/messenger/api/todo/export/today', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { 'x-messenger-interaction': 'user' } });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new ApiError(res.status, String(json.error ?? `http_${res.status}`), String(json.message ?? '파일을 받지 못했습니다.'), json);
    }
    const blob = await res.blob();
    const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = m?.[1] ?? 'rounds.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  },
};

