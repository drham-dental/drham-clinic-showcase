// 가짜 데이터 정의 (ToDo 3.8). Design.md의 가짜 명단(닥터함치과 8명)만 쓴다. 실제 직원 정보 금지.
// 입사일·근무 요일·주소·생년월일은 모두 지어낸 값이다.

export const FAKE_CLINIC_NAME = '닥터함치과';

/** Design.md §6 가짜 명단의 이름(실제 이름 0건 확인용). */
export const DESIGN_FAKE_NAMES = ['김하늘', '이바다', '박구름', '최별', '정바람', '한솔', '강노을', '윤달'] as const;

export interface FakeStaff {
  name: (typeof DESIGN_FAKE_NAMES)[number];
  jobTitle: string;
  hireDate: string;
  employmentType: 'regular' | 'part_time';
  /** [월, 화, 수, 목, 금, 토, 일] 분 */
  dailyMinutes: number[];
  dailyBreakMinutes: number[] | null;
  /** 출근 시각(시:분, 서울) */
  startTime: string;
  phone: string;
  gender: 'female' | 'male';
  birthDate: string;
  role: 'desk' | 'staff';
}

const FT = [480, 480, 480, 480, 480, 0, 0];
const FT_BREAK = [60, 60, 60, 60, 60, 0, 0];

export const FAKE_STAFF: FakeStaff[] = [
  { name: '김하늘', jobTitle: '치과위생사', hireDate: '2019-03-04', employmentType: 'regular', dailyMinutes: FT, dailyBreakMinutes: FT_BREAK, startTime: '09:00', phone: '010-0000-0101', gender: 'female', birthDate: '1993-05-17', role: 'staff' },
  { name: '이바다', jobTitle: '코디네이터', hireDate: '2021-07-01', employmentType: 'regular', dailyMinutes: FT, dailyBreakMinutes: FT_BREAK, startTime: '09:00', phone: '010-0000-0102', gender: 'female', birthDate: '1990-11-02', role: 'staff' },
  // 알바 주 24시간: 월~목 6시간, 휴게 30분(근무표)
  { name: '박구름', jobTitle: '없음', hireDate: '2025-03-02', employmentType: 'part_time', dailyMinutes: [360, 360, 360, 360, 0, 0, 0], dailyBreakMinutes: [30, 30, 30, 30, 0, 0, 0], startTime: '09:30', phone: '010-0000-0103', gender: 'female', birthDate: '2001-02-21', role: 'staff' },
  { name: '최별', jobTitle: '간호조무사', hireDate: '2023-11-13', employmentType: 'regular', dailyMinutes: FT, dailyBreakMinutes: FT_BREAK, startTime: '09:00', phone: '010-0000-0104', gender: 'female', birthDate: '1996-08-30', role: 'staff' },
  { name: '정바람', jobTitle: '치과위생사', hireDate: '2026-02-02', employmentType: 'regular', dailyMinutes: FT, dailyBreakMinutes: FT_BREAK, startTime: '09:00', phone: '010-0000-0105', gender: 'male', birthDate: '1999-12-09', role: 'staff' },
  // 알바 주 12시간(15시간 미만): 화·목 6시간 → 연차·주휴 대상 아님
  { name: '한솔', jobTitle: '없음', hireDate: '2026-02-03', employmentType: 'part_time', dailyMinutes: [0, 360, 0, 360, 0, 0, 0], dailyBreakMinutes: [0, 30, 0, 30, 0, 0, 0], startTime: '13:00', phone: '010-0000-0106', gender: 'male', birthDate: '2003-04-11', role: 'staff' },
  { name: '강노을', jobTitle: '없음', hireDate: '2014-05-12', employmentType: 'regular', dailyMinutes: FT, dailyBreakMinutes: FT_BREAK, startTime: '08:50', phone: '010-0000-0107', gender: 'female', birthDate: '1985-01-25', role: 'staff' },
  { name: '윤달', jobTitle: '없음', hireDate: '2024-10-21', employmentType: 'regular', dailyMinutes: FT, dailyBreakMinutes: FT_BREAK, startTime: '08:55', phone: '010-0000-0108', gender: 'female', birthDate: '1997-06-06', role: 'desk' },
];

/**
 * 퇴사한 가짜 직원 1명(대시보드 '퇴직 정산 지급 기한 임박' 알림 미리보기용, Q14).
 * 마지막 근무일 = 기준일 9일 전 → 퇴직일 8일 전 → 지급 기한은 기준일 5일 뒤(알림은 7일 전부터).
 */
/**
 * 두 번째 원장(보존과, 가짜 · 0022 Q28). Design.md 명단 밖의 지어낸 이름. 기준일에 입사로 넣어 연차·출퇴근 기록이 없고
 * 다른 직원의 가짜 기록(난수 순서)에 영향이 없다. 메신저 사람 목록에는 표시 라벨 '보존과 원장'으로 나온다.
 */
export const FAKE_DENTIST = { name: '오솔', jobTitle: '치과의사', displayName: '보존과 원장', phone: '010-0000-0110', gender: 'male', birthDate: '1984-05-05' } as const;

/** 메신저 표시 라벨(가짜, 0022 Q28): 실장 강노을 = '팀장' 접두어. 데스크 윤달은 데스크 계정에서 자동 '데스크' */
export const FAKE_LABELS: { name: string; prefix: string }[] = [{ name: '강노을', prefix: '팀장' }];

export const FAKE_RETIREE = { name: '서가을', jobTitle: '간호조무사', hireDate: '2023-03-02', lastWorkDaysAgo: 9, phone: '010-0000-0109' } as const;

/**
 * 가짜 달력(2025-10 ~ 2026-12). 실제 공휴일과 다를 수 있다 — 운영에서는 원장님이 매년 설정 화면에서 입력한다.
 * Design.md §6의 2026년 가을 공휴일(9/24~26 추석, 10/3, 10/5 대체, 10/9, 12/25)을 포함한다.
 */
export const FAKE_HOLIDAYS: [string, string][] = [
  ['2025-10-03', '개천절'], ['2025-10-06', '추석'], ['2025-10-07', '추석 연휴'], ['2025-10-08', '대체공휴일'],
  ['2025-10-09', '한글날'], ['2025-12-25', '성탄절'],
  ['2026-01-01', '신정'], ['2026-02-16', '설 연휴'], ['2026-02-17', '설날'], ['2026-02-18', '설 연휴'],
  ['2026-03-02', '대체공휴일'], ['2026-05-05', '어린이날'], ['2026-05-25', '대체공휴일'], ['2026-06-03', '지방선거일'],
  ['2026-08-17', '대체공휴일'], ['2026-09-24', '추석 연휴'], ['2026-09-25', '추석'], ['2026-09-26', '추석 연휴'],
  ['2026-10-03', '개천절'], ['2026-10-05', '대체공휴일'], ['2026-10-09', '한글날'], ['2026-12-25', '성탄절'],
];

/** 제62조 합의서로 연차를 대체한 징검다리 휴무일(가짜) */
export const FAKE_ART62 = {
  agreementNo: '2026-01',
  agreedOn: '2026-01-15',
  workerRepName: '강노을',
  validFrom: '2026-01-15',
  validTo: '2026-12-31',
  description: '2026년 징검다리 휴무일(10/2 금) 연차 대체',
  originalLocation: '원장실 금고 A칸 (가짜)',
  days: ['2026-10-02'],
};

/** 결정적 가짜 난수(실행할 때마다 같은 데이터). mulberry32 */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 미리보기 키오스크 시험용 가짜 QR 토큰(n번째 직원). 실제 운영 카드는 무작위로 발급한다. */
export function fakeCardToken(index: number): string {
  return `preview-fake-card-${String(index + 1).padStart(2, '0')}`;
}

/** 미리보기 전용 로그인 정보(가짜). 운영 서버에는 없다 — 운영은 설치 시 admin/12345 → 첫 로그인에서 반드시 변경. */
export const PREVIEW_STAFF_PIN = '7319';
export const PREVIEW_DESK_LOGIN = { loginId: 'desk1', password: 'Preview-desk-2026' };

/**
 * 대기실 TV 가짜 데이터용 이름 가리기(2026-10-24 메신저 합의 — **실제 가리기는 메신저 서버가 한다**, 원장 기본 '김○수').
 * 미리보기 씨앗·시험이 메신저 서버와 같은 모양의 masked_name을 넣으려고 쓰는 참고 구현이다.
 *  - 한글 2자: 첫 글자 + ○ (김○) · 3자 이상: 첫·끝 글자만 남김(김○수, 남○○수) · 1자: ○
 *  - 로마자: 낱말마다 첫 글자 + 남은 글자 수만큼 ○ (John Smith → J○○○ S○○○○)
 *  - 그 밖의 문자: 첫 글자 + ○○
 */
export function fakeMaskName(name: string): string {
  const n = name.trim();
  if (n === '') return '';
  const chars = [...n];
  if (/^[\uAC00-\uD7A3]+$/u.test(n)) {
    if (chars.length === 1) return '○';
    if (chars.length === 2) return `${chars[0]}○`;
    return chars[0] + '○'.repeat(chars.length - 2) + chars.at(-1);
  }
  if (/^[A-Za-z][A-Za-z\s.'-]*$/.test(n)) {
    return n
      .split(/\s+/)
      .map((w) => (w ? w[0] + '○'.repeat(w.length - 1) : w))
      .join(' ');
  }
  return `${chars[0]}○○`;
}

/** 미리보기 대기실 TV(가짜 환자 — 고전 소설 인물 이름 등). 이름은 fakeMaskName으로 가려서 masked_name에 넣는다 */
export const FAKE_QUEUE: { name: string; status: 'waiting' | 'in_treatment'; department: string; receptionNo: string; minutesAgo: number }[] = [
  { name: '이몽룡', status: 'in_treatment', department: '대표원장', receptionNo: '101', minutesAgo: 25 },
  { name: '성춘향', status: 'in_treatment', department: '보존과', receptionNo: '102', minutesAgo: 18 },
  { name: '홍길동', status: 'waiting', department: '대표원장', receptionNo: '103', minutesAgo: 12 },
  { name: '남궁민수', status: 'waiting', department: '보존과', receptionNo: '104', minutesAgo: 9 },
  { name: 'John Smith', status: 'waiting', department: '대표원장', receptionNo: '105', minutesAgo: 7 },
  { name: '심청', status: 'waiting', department: '보존과', receptionNo: '106', minutesAgo: 3 },
];

/** 메신저 자리 — 공용 PC(station) 위치(0020, 2026-10-24 원장 결정). 데스크·원장실은 desk·owner 기기 위치로 따로 넣는다 */
export const FAKE_STATION_PLACES = ['체어 1', '체어 2', '체어 3', '진료실 1', '진료실 2', '상담실'] as const;
