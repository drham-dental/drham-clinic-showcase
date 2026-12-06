// 관리자 대시보드(ToDo 6장): 호스트 감시 기록(ops.health_snapshot.metrics).
// ops/ops-agent.sh 는 켠 뒤 한 번, 30분마다, 그리고 원장이 서버 상태 화면을 열 때 확인한다.
// 상태가 같으면 최대 60분까지 새 줄을 넣지 않는다.
// 서버 상태 카드(6.2)와 경고 규칙(6.7)으로 바꾸는 순수 함수. 원장 홈 경고 카드와 대시보드가 같은 규칙을 쓴다.
// 백업 실패·NAS 연결 끊김·24시간 초과는 DB 함수 ops.backup_warning(), 복원 시험·기동 점검은 routes/ops.ts에서 따로 본다.

export type Tone = 'green' | 'amber' | 'red' | 'gray';
export interface HealthItem {
  key: string;
  label: string;
  tone: Tone;
  text: string;
}
export interface HealthWarning {
  level: 'red' | 'yellow';
  code: string;
  message: string;
}
export interface Snapshot {
  at: Date | string;
  metrics: Record<string, unknown>;
}

/** 경고 기준값(6.7) */
export const HEALTH_LIMITS = {
  /** 감시 기록이 이보다 오래되면 '감시 멈춤'. 30분마다 확인하고, 같은 상태는 최대 60분까지 새 줄을 넣지 않는다. */
  staleMinutes: 90,
  diskPercent: 80,
  memoryPercent: 90,
  tempCelsius: 85,
  certDays: 30,
  /** NAS 여유 공간이 전체의 이 비율 아래면 '용량 부족' */
  nasFreeRatio: 0.1,
} as const;

type Num = number | null;
const num = (v: unknown): Num => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** 바이트 → '410GB'·'1.6TB' */
export function bytesText(b: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = b;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : Math.round(v * 10) / 10}${units[i]}`;
}

/** 초 → '3일 4시간'·'25분' */
export function durationText(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return h ? `${d}일 ${h}시간` : `${d}일`;
  if (h) return m ? `${h}시간 ${m}분` : `${h}시간`;
  return `${m}분`;
}

function ageMinutes(snap: Snapshot, now: Date): number {
  return (now.getTime() - new Date(snap.at).getTime()) / 60_000;
}

/** 서버 상태 카드(6.2): 점(초록/앰버/빨강/회색) + 문구. 값이 없으면 회색 '기록 없음' */
export function healthItems(snap: Snapshot | null, now: Date): HealthItem[] {
  if (!snap) return [{ key: 'agent', label: '서버 감시', tone: 'gray', text: '감시 기록 없음(켜질 때 한 번, 이후 30분마다)' }];
  const m = snap.metrics;
  const age = ageMinutes(snap, now);
  const items: HealthItem[] = [];
  items.push({
    key: 'agent',
    label: '서버 감시',
    tone: age > HEALTH_LIMITS.staleMinutes ? 'amber' : 'green',
    text: age > HEALTH_LIMITS.staleMinutes ? `${durationText(age * 60)} 넘게 기록 없음 — 감시가 멈췄을 수 있음` : '30분마다 확인, 상태가 바뀌면 기록',
  });
  const cpu = num(obj(m.cpu).percent);
  const mem = num(obj(m.memory).percent);
  if (cpu !== null || mem !== null) {
    items.push({
      key: 'cpu_memory',
      label: 'CPU · 메모리',
      tone: mem !== null && mem > HEALTH_LIMITS.memoryPercent ? 'amber' : 'green',
      text: `${cpu ?? '–'}% · ${mem ?? '–'}%`,
    });
  }
  const disk = obj(m.disk);
  const diskPct = num(disk.percent);
  if (diskPct !== null) {
    const free = num(disk.free_bytes);
    items.push({
      key: 'disk',
      label: '서버 디스크',
      tone: diskPct > HEALTH_LIMITS.diskPercent ? 'amber' : 'green',
      text: `${diskPct}% 사용${free !== null ? ` · 남은 ${bytesText(free)}` : ''}`,
    });
  }
  const temp = num(obj(m.temp).celsius);
  if (temp !== null) items.push({ key: 'temp', label: 'CPU 온도', tone: temp > HEALTH_LIMITS.tempCelsius ? 'amber' : 'green', text: `${temp}°C` });
  const up = num(m.uptime_seconds);
  if (up !== null) items.push({ key: 'uptime', label: '켜진 지', tone: 'green', text: durationText(up) });
  const sync = bool(obj(m.time_sync).synchronized);
  items.push({ key: 'time_sync', label: '시간 동기화', tone: sync === null ? 'gray' : sync ? 'green' : 'amber', text: sync === null ? '기록 없음' : sync ? '정상' : '맞춰지지 않음 — 출퇴근 시각 기준 확인' });
  const smart = bool(obj(m.smart).passed);
  items.push({ key: 'smart', label: '디스크 건강(SMART)', tone: smart === null ? 'gray' : smart ? 'green' : 'red', text: smart === null ? '기록 없음' : smart ? '정상' : '이상 — 디스크 교체 준비, 백업 확인' });
  const nas = obj(m.nas);
  const nasOk = bool(nas.connected);
  const nasFree = num(nas.free_bytes);
  const nasTotal = num(nas.total_bytes);
  items.push({
    key: 'nas',
    label: '원내 NAS',
    tone: nasOk === null ? 'gray' : !nasOk ? 'red' : nasFree !== null && nasTotal ? (nasFree / nasTotal < HEALTH_LIMITS.nasFreeRatio ? 'amber' : 'green') : 'green',
    text: nasOk === null ? '기록 없음' : !nasOk ? '연결 끊김 — NAS 전원·랜선 확인' : nasFree !== null ? `연결됨 · 남은 ${bytesText(nasFree)}` : '연결됨',
  });
  const c = obj(m.containers);
  const run = num(c.running);
  const exp = num(c.expected);
  if (run !== null && exp !== null) items.push({ key: 'containers', label: '프로그램(컨테이너)', tone: run < exp ? 'red' : 'green', text: `${run}/${exp}개 실행 중` });
  const cert = num(obj(m.cert).days_left);
  if (cert !== null) items.push({ key: 'cert', label: '내부 인증서', tone: cert <= HEALTH_LIMITS.certDays ? 'amber' : 'green', text: cert < 0 ? '만료됨' : `${cert}일 남음` });
  const u = obj(m.updates);
  const sec = num(u.security);
  const reboot = bool(u.reboot_required);
  if (sec !== null || reboot !== null) {
    items.push({
      key: 'updates',
      label: '보안 업데이트',
      tone: reboot ? 'amber' : 'green',
      text: `${sec ? `대기 ${sec}건` : '대기 없음'}${reboot ? ' · 재부팅 필요(04:30 자동)' : ''}`,
    });
  }
  const dbBytes = num(m.db_bytes);
  if (dbBytes !== null) items.push({ key: 'db', label: 'DB 크기', tone: 'green', text: bytesText(dbBytes) });
  return items;
}

/** 경고 규칙(6.7) 중 호스트 감시 기록에서 나오는 것. 원장 홈 경고 카드에도 같은 문구로 표시 */
export function healthWarnings(snap: Snapshot | null, now: Date): HealthWarning[] {
  if (!snap) return [];
  const m = snap.metrics;
  const out: HealthWarning[] = [];
  const age = ageMinutes(snap, now);
  if (age > HEALTH_LIMITS.staleMinutes) out.push({ level: 'yellow', code: 'agent_stale', message: `서버 감시 기록이 ${durationText(age * 60)} 넘게 없습니다(감시 프로그램 확인).` });
  if (bool(obj(m.smart).passed) === false) out.push({ level: 'red', code: 'smart', message: '서버 디스크 건강 점검(SMART)에서 이상이 나왔습니다. 디스크 교체를 준비하고 최근 백업을 확인하세요.' });
  const run = num(obj(m.containers).running);
  const exp = num(obj(m.containers).expected);
  if (run !== null && exp !== null && run < exp) out.push({ level: 'red', code: 'containers', message: `서버 프로그램 ${exp}개 중 ${run}개만 실행 중입니다.` });
  const disk = num(obj(m.disk).percent);
  if (disk !== null && disk > HEALTH_LIMITS.diskPercent) out.push({ level: 'yellow', code: 'disk', message: `서버 디스크 사용이 ${disk}%입니다(${HEALTH_LIMITS.diskPercent}% 초과).` });
  const nas = obj(m.nas);
  const free = num(nas.free_bytes);
  const total = num(nas.total_bytes);
  if (bool(nas.connected) !== false && free !== null && total && free / total < HEALTH_LIMITS.nasFreeRatio) {
    out.push({ level: 'yellow', code: 'nas_space', message: `원내 NAS 남은 공간이 ${bytesText(free)}(${Math.round((free / total) * 100)}%)입니다. 오래된 파일 정리나 디스크 추가가 필요합니다.` });
  }
  const cert = num(obj(m.cert).days_left);
  if (cert !== null && cert <= HEALTH_LIMITS.certDays) out.push({ level: 'yellow', code: 'cert', message: cert < 0 ? '내부 인증서가 만료되었습니다.' : `내부 인증서가 ${cert}일 뒤 만료됩니다.` });
  if (bool(obj(m.time_sync).synchronized) === false) out.push({ level: 'yellow', code: 'time_sync', message: '서버 시간 동기화가 되지 않습니다(출퇴근 시각의 기준).' });
  return out;
}

/** 로그 문구의 개인정보 가림(6.4): 전화번호·6자리 이상 숫자(PIN·주민번호 조각 등) */
export function maskPii(text: string): string {
  return text.replace(/01[016789][-\s]?\d{3,4}[-\s]?\d{4}/g, '010-****-****').replace(/\d{6,}/g, (s) => '*'.repeat(s.length));
}

export interface LogEntry {
  at: string;
  kind: 'error' | 'warn' | 'login' | 'export';
  code: string;
  message: string;
}
export interface LogGroup extends LogEntry {
  count: number;
  firstAt: string;
}

/** 같은 종류·코드·문구는 한 줄로(6.4 '같은 에러 묶음'). 최근 것이 위 */
export function groupLogs(entries: LogEntry[]): LogGroup[] {
  const map = new Map<string, LogGroup>();
  for (const e of entries) {
    const key = `${e.kind}|${e.code}|${e.message}`;
    const g = map.get(key);
    if (g) {
      g.count++;
      if (e.at > g.at) g.at = e.at;
      if (e.at < g.firstAt) g.firstAt = e.at;
    } else map.set(key, { ...e, count: 1, firstAt: e.at });
  }
  return [...map.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
}
