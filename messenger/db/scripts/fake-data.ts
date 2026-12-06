// 가짜 데이터 정의. 실제 직원·환자 정보는 절대 넣지 않는다(ToDo 개발 규칙).
// 이름은 일부러 "역할 + 알파벳" 형태로 만들어 실제 사람과 헷갈리지 않게 한다.

/** 계정 종류(포털 core.account.role). 비밀번호·PIN 해시는 가짜 문자열이라 이 계정들로는 포털에 로그인할 수 없다 */
export type FakeAccountRole = 'owner' | 'desk' | 'staff';
export type FakeStaff = {
  name: string;
  jobTitle: string;
  hireDate: string;
  retiredOn?: string;
  accounts: FakeAccountRole[];
  /** 포털 0022 core.person_label(원장이 포털 '메신저 표시'에서 정함). prefix = 이름 앞 접두어, displayName = 이름 대신 쓸 표시 이름 */
  label?: { prefix?: string; displayName?: string };
};

/** 해시 칸에 넣는 가짜 값(argon2 형식이 아니라 어떤 비밀번호·PIN 과도 맞지 않음) */
export const FAKE_HASH = 'dev-fake-hash-not-a-real-password';

/**
 * 원장 계정(포털 admin, 계정은 하나뿐 — account_single_owner). 직원 기록에 연결하지 않는다 → 포털 0022 사람 목록에 '대표원장'으로 나오고,
 * 포털 세션 이름이 null 이라 메신저도 '대표원장'을 쓴다(그 경로를 시험하려고 일부러 연결하지 않음)
 */
export const FAKE_OWNER = { login: 'fake-owner' } as const;

export const FAKE_STAFF: FakeStaff[] = [
  // 두 번째 원장(보존과). 원장 계정은 하나뿐이라 직원 PIN 계정만 — 표시 이름 '보존과 원장'(포털 0022 가짜 데이터와 같은 꼴)
  { name: '원장 B (가짜)', jobTitle: '치과의사', hireDate: '2021-03-02', accounts: ['staff'], label: { displayName: '보존과 원장' } },
  // 데스크 계정이 있으면 포털이 자동으로 '데스크' 접두어를 붙인다 → 화면에는 '데스크 직원 A'(이름에 '데스크'를 넣으면 '데스크 데스크 …'가 됨)
  { name: '직원 A', jobTitle: '데스크', hireDate: '2023-03-02', accounts: ['desk', 'staff'] },
  { name: '직원 B', jobTitle: '데스크', hireDate: '2024-09-02', accounts: ['desk', 'staff'] },
  { name: '진료 스탭 A', jobTitle: '치과위생사', hireDate: '2022-05-02', accounts: ['staff'], label: { prefix: '팀장' } },
  { name: '진료 스탭 B', jobTitle: '치과위생사', hireDate: '2023-11-01', accounts: ['staff'] },
  { name: '진료 스탭 C', jobTitle: '치과위생사', hireDate: '2025-02-03', accounts: ['staff'] },
  { name: '기공사 A', jobTitle: '치과기공사', hireDate: '2021-08-02', accounts: ['staff'] },
  { name: '아르바이트 A', jobTitle: '데스크 보조', hireDate: '2026-07-01', accounts: ['staff'] },
  // 퇴사 처리 확인용(M1: PIN 무효·세션 종료)
  { name: '퇴사 직원 A', jobTitle: '치과위생사', hireDate: '2022-01-03', retiredOn: '2026-06-30', accounts: ['staff'] },
];

export type FakeDevice = { name: string; purpose: 'desk' | 'owner' | 'station' | 'display'; location: string };

/** PC 14대 + 대기실 TV 1대 = 15대 (Concept 2.1 + 원장님 2026-10-24 22:14 자리 구성: 상담실 추가) */
export const FAKE_DEVICES: FakeDevice[] = [
  { name: '데스크 PC', purpose: 'desk', location: '데스크' },
  { name: '원장실 PC', purpose: 'owner', location: '원장실' },
  ...[1, 2, 3].map((n) => ({ name: `진료실 ${n} PC`, purpose: 'station' as const, location: `진료실 ${n}` })),
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ name: `체어 ${n} PC`, purpose: 'station' as const, location: `체어 ${n}` })),
  { name: '기공실 PC', purpose: 'station', location: '기공실' },
  { name: '상담실 PC', purpose: 'station', location: '상담실' },
  { name: '대기실 TV', purpose: 'display', location: '대기실' },
];

/** npm run dev:session 의 장면들: 어느 기기에서 누가 포털에 로그인한 상태인지(staff 가 없으면 기기 쿠키만) */
export type FakeSessionScenario = { device: string; staff?: string; role?: FakeAccountRole; note: string };
// 원장 장면은 staff 를 비운 채 role:'owner' — 직원 기록 없는 원장 계정(FAKE_OWNER)으로 로그인한 상태

export const FAKE_SESSION_SCENARIOS: Record<string, FakeSessionScenario> = {
  desk: { device: '데스크 PC', staff: '직원 A', role: 'desk', note: '데스크 근무자 — "근무자: 직원 A", 보낸 사람 표시는 "데스크 직원 A"' },
  owner: { device: '원장실 PC', role: 'owner', note: '원장실 — 관리자(포털 원장 계정, 직원 기록 없음 → "대표원장")' },
  chair3: { device: '체어 3 PC', staff: '진료 스탭 A', role: 'staff', note: '체어 3 에서 개인 PIN 로그인 — "근무자: 진료 스탭 A"(1분 무입력이면 공용 상태로)' },
  'owner-b': { device: '원장실 PC', staff: '원장 B (가짜)', role: 'staff', note: '보존과 원장(직원 PIN 로그인) — 보낸 사람·1:1 제목이 "보존과 원장"' },
  room1: { device: '진료실 1 PC', staff: '진료 스탭 B', role: 'staff', note: '진료실 1 에서 개인 PIN 로그인' },
  lab: { device: '기공실 PC', staff: '기공사 A', role: 'staff', note: '기공실 에서 개인 PIN 로그인' },
  retired: { device: '체어 1 PC', staff: '퇴사 직원 A', role: 'staff', note: '퇴사자 — 메신저가 거절해야 함' },
  tv: { device: '대기실 TV', note: '대기실 TV — 기기 쿠키만(로그인 없음), 표시 전용' },
  'chair3-nobody': { device: '체어 3 PC', note: '체어 3 기기 쿠키만(사람 로그인 없음) — 공용 상태(장소 모드)' },
  'desk-nobody': { device: '데스크 PC', note: '데스크 기기 쿠키만(사람 로그인 없음) — 개인 로그인 필요("포털에서 로그인해 주세요")' },
};

/**
 * [개발 시드] 채널을 보는 기기와 기기별 알림 강도(Concept 5.1·7.2). 운영에서는 관리 화면(S7, M12)이 정한다.
 * 자리 이름의 앞부분으로 자리 종류를 가린다(가짜 데이터 전용 — 메신저 서버는 이름으로 판단하지 않음).
 */
type PlaceKind = 'desk' | 'owner' | 'room' | 'chair' | 'lab' | 'consult';
export function placeKind(location: string): PlaceKind | null {
  if (location === '데스크') return 'desk';
  if (location === '원장실') return 'owner';
  if (location.startsWith('진료실')) return 'room';
  if (location.startsWith('체어')) return 'chair';
  if (location === '기공실') return 'lab';
  if (location === '상담실') return 'consult';
  return null;
}
/** 채널 key → 자리 종류별 알림 강도(없으면 그 채널을 보지 않음). 0 = 무음(보이기만) */
export const FAKE_CHANNEL_MEMBERS: Record<string, Partial<Record<PlaceKind, number>>> = {
  notice: { desk: 1, owner: 1, room: 1, chair: 0, lab: 1, consult: 1 },
  desk: { desk: 1, owner: 1, room: 1, chair: 0, consult: 1 },
  clinic: { room: 1, chair: 0, owner: 1, desk: 0 },
  lab: { lab: 2, room: 1, owner: 1, desk: 0 },
};

/** [M3] 시드가 넣는 가짜 공지(고정). 실제 일정이 아니다 */
export const FAKE_NOTICE = {
  title: '11/3(월) 오후 휴진 안내 (가짜 공지)',
  body: '11/3(월) 오후는 원내 교육으로 휴진합니다. 오전 진료는 평소대로입니다. (개발용 가짜 공지)',
} as const;
