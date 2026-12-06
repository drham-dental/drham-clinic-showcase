// ④ 원장 홈 — 승인 대기 건수, 오늘 연차자, 바로가기, 확인이 필요한 항목, 시스템 상태(마지막 성공 백업).
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { useRefreshWhenVisible, useStableCall } from '../lib/refresh';
import { dateTime, longDate, seoulToday, UNIT_LABEL } from '../lib/format';
import { useToast } from '../lib/session';
import { ErrorBox, Header, Loading, Status, Warn } from '../components/ui';
import { DailySummary, type DailyMonth } from './AttendanceDays';
import { CompensatoryNotices } from './Compensatory';
import { OwnerNotices } from './OwnerNotices';
import { RetentionBanner } from './Retention';
import { HourlySummary, type HourlyMonth } from './HourlyWork';

interface HomeData {
  dataKind: string;
  warnings: { level: 'red' | 'yellow'; code: string; message: string; count?: number }[];
  pending: { count: number; overdue: { id: string; name: string }[] };
  locked: { accountId: string; staffId: string | null; role: string; name: string }[];
  initialPins: { staffId: string; name: string }[];
  backup: {
    ok: boolean;
    message: string;
    nasConnected: boolean | null;
    targets: { target: 'nas'; last_success: string | null; last_ok: boolean | null; stale: boolean }[];
  };
  restoreTest: { at: string; ok: boolean } | null;
  accrual: { run_for: string; ok: boolean | null; inserted_count: number | null } | null;
  bootCheck: { at: string; check: { ok: boolean; problems: string } } | null;
  dailyAttendance?: { month: string; payday: boolean; staff: DailyMonth[] };
  hourlyWork?: { month: string; payday: boolean; staff: HourlyMonth[] };
}

// 백업은 원내 NAS로만(2026-10-21 원장 확정, 클라우드 없음)
export const TARGET_LABEL = { nas: '원내 NAS' } as const;

export function useOwnerHome() {
  const query = useQuery<HomeData>({ queryKey: ['owner-home'], queryFn: () => get('/api/owner/home') });
  const refresh = useStableCall(() => query.refetch());
  useRefreshWhenVisible(refresh);
  return query;
}

export function OwnerHome() {
  const today = seoulToday();
  const home = useOwnerHome();
  const todayLeave = useQuery<{ requests: { id: string; name: string; unit: string }[] }>({
    queryKey: ['today-leave', today],
    queryFn: () => get(`/api/leave/requests?status=approved&from=${today}&to=${today}`),
  });
  const todayComp = useQuery<{ entries: { id: string; name: string }[] }>({
    queryKey: ['today-comp', today],
    queryFn: () => get(`/api/compensatory?from=${today}&to=${today}`),
  });
  const staff = useQuery<{ staff: unknown[] }>({ queryKey: ['staff'], queryFn: () => get('/api/staff') });
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();

  if (home.isLoading) return <Loading />;
  if (home.error) return <ErrorBox error={home.error} />;
  const h = home.data!;
  const unlock = async (staffId: string, name: string) => {
    await post(`/api/staff/${staffId}/unlock`);
    toast(`${name} 님 잠금을 풀었습니다.`);
    qc.invalidateQueries({ queryKey: ['owner-home'] });
  };
  const action = (code: string) => {
    switch (code) {
      case 'backup':
      case 'restore_test':
      case 'restore_test_due':
      case 'boot_check':
      case 'accrual':
        return <button className="btn secondary" onClick={() => nav('/owner/system')}>대시보드에서 확인</button>;
      case 'corrections':
      case 'punch_reviews':
        return <button className="btn secondary" onClick={() => nav('/owner/attendance-review')}>출퇴근 확인함</button>;
      case 'daily_attendance_payday':
        return <button className="btn secondary" onClick={() => nav('/attendance-days')}>출근일수 달력</button>;
      case 'hourly_work_payday':
      case 'hourly_work_missing':
        return <button className="btn secondary" onClick={() => nav('/hourly-work')}>근로시간 합산</button>;
      case 'pending_overdue':
        return <button className="btn secondary" onClick={() => nav('/calendar?show=pending')}>연차 달력에서 승인</button>;
      case 'photo_consent':
      case 'initial_pin':
      case 'settlement_due':
        return <button className="btn secondary" onClick={() => nav('/owner/staff')}>직원 명부</button>;
      default:
        return null;
    }
  };
  const warnings = h.warnings.filter((w) => w.code !== 'locked');
  const redFirst = [...warnings].sort((a, b) => warnRank(a) - warnRank(b));

  return (
    <>
      <Header title="원장 홈" back={false} />
      <main className="page">
        <div>
          <h1 className="title-l">원장님, 오늘 확인할 내용입니다</h1>
          <div className="sub">{longDate(today)}</div>
        </div>

        <OwnerCards pending={h.pending.count} />

        <div className="grid" style={{ '--min': '300px' } as React.CSSProperties}>
          <button className="card dark clickable stack" style={{ gap: 8 }} onClick={() => nav('/calendar?show=pending')}>
            <span className="small" style={{ opacity: 0.85 }}>승인 대기</span>
            <span className="display num">{h.pending.count}<span style={{ fontSize: 24 }}>건</span></span>
            <span>연차 달력에서 승인 →</span>
          </button>
          <div className="card stack">
            <h2 className="card-title" style={{ margin: 0 }}>오늘 연차자</h2>
            {todayLeave.data?.requests.length ? (
              todayLeave.data.requests.map((r) => (
                <div key={r.id} className="row between">
                  <b>{r.name}</b>
                  <span className="badge">{UNIT_LABEL[r.unit]}</span>
                </div>
              ))
            ) : (
              <span className="sub">오늘은 연차자가 없습니다.</span>
            )}
            {(todayComp.data?.entries.length ?? 0) > 0 && (
              <div className="stack" style={{ gap: 6 }} aria-label="오늘 보상반차">
                <span className="small sub">보상반차</span>
                {todayComp.data!.entries.map((r) => (
                  <div key={r.id} className="row between">
                    <b>{r.name}</b>
                    <span className="badge">보상반차</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <OwnerNotices />
        <RetentionBanner />
        <CompensatoryNotices enabled />
        <div className="grid" style={{ '--min': '190px', gap: 16 } as React.CSSProperties}>
          <Shortcut title="주간 근무시간" desc="지난주 · 15시간 기준" onClick={() => nav('/owner/hours')} />
          <Shortcut title="직원 명부" desc={`${staff.data?.staff.length ?? '–'}명`} onClick={() => nav('/owner/staff')} />
          <Shortcut title="연차 달력 · 승인" desc={h.pending.count ? <span className="badge">승인 대기 {h.pending.count}건</span> : '승인 대기 없음'} onClick={() => nav('/calendar')} />
          <Shortcut
            title="관리자 대시보드"
            desc={
              <Status tone={h.backup.ok ? 'green' : 'red'}>{h.backup.ok ? '서버 · 백업 정상' : '백업 확인 필요'}</Status>
            }
            onClick={() => nav('/owner/system')}
          />
          <Shortcut title="메신저 · 할 일" desc="공통 첫 화면" onClick={() => nav('/home')} />
          <Shortcut title="보상반차" desc="오전 반차 · 연차에서 빼지 않음" onClick={() => nav('/compensatory')} />
          <Shortcut title="자동 출석" desc="휴대폰" onClick={() => nav('/lan-attendance')} />
          <Shortcut title="설정" desc="자동 로그아웃 · 보상반차 대상" onClick={() => nav('/settings')} />
          <Shortcut title="기기 자리 이름 바꾸기" desc="체어·데스크 PC" onClick={() => nav('/owner/devices')} />
        </div>

        {((h.dailyAttendance?.staff.length ?? 0) > 0 || (h.hourlyWork?.staff.length ?? 0) > 0) && (
          <section className="card stack" aria-label="이번 달 급여 계산">
            <h2 className="card-title" style={{ margin: 0 }}>이번 달 급여 계산 · {(h.dailyAttendance ?? h.hourlyWork)!.month}{(h.dailyAttendance ?? h.hourlyWork)!.payday ? ' · 오늘 급여일' : ''}</h2>
            {(h.dailyAttendance?.staff.length ?? 0) > 0 && (
              <div className="stack" aria-label="출근일수(일당)">
                <div className="row between">
                  <b>출근일수(일당)</b>
                  <button className="btn text" onClick={() => nav('/attendance-days')}>달력 →</button>
                </div>
                {h.dailyAttendance!.staff.map((s) => <DailySummary key={s.staffId} s={s} today={today} />)}
              </div>
            )}
            {(h.hourlyWork?.staff.length ?? 0) > 0 && (
              <div className="stack" aria-label="근로시간 합산(시급)">
                <div className="row between">
                  <b>근로시간 합산(시급)</b>
                  <button className="btn text" onClick={() => nav('/hourly-work')}>날짜별 →</button>
                </div>
                {h.hourlyWork!.staff.map((s) => <HourlySummary key={s.staffId} s={s} today={today} />)}
              </div>
            )}
          </section>
        )}

        {(redFirst.length > 0 || h.locked.length > 0) && (
          <section className="card stack">
            <h2 className="card-title" style={{ margin: 0 }}>확인이 필요한 항목 {redFirst.length + h.locked.length}건</h2>
            {redFirst.filter((w) => w.level === 'red').map((w, i) => (
              <Warn key={`${w.code}-${i}`} red title={w.message} action={action(w.code)} />
            ))}
            {h.locked.map((l) => (
              <Warn
                key={l.accountId}
                title={`${l.name} ${l.role === 'staff' ? 'PIN' : '로그인'} 잠김`}
                desc="5번 잘못 입력해 잠겼습니다. 본인 확인 뒤 풀어 주세요."
                action={l.staffId ? <button className="btn secondary" onClick={() => unlock(l.staffId!, l.name)}>잠금 해제</button> : null}
              />
            ))}
            {redFirst.filter((w) => w.level !== 'red').map((w, i) => (
              <Warn key={`${w.code}-${i}`} title={w.message} action={action(w.code)} />
            ))}
          </section>
        )}

        <section className="card stack">
          <div className="row between">
            <h2 className="card-title" style={{ margin: 0 }}>시스템 상태</h2>
            <button className="btn text" onClick={() => nav('/owner/system')}>자세히 →</button>
          </div>
          <div className="grid" style={{ '--min': '220px', gap: 16 } as React.CSSProperties}>
            {h.backup.targets.map((t) => (
              <div key={t.target} className="stack" style={{ gap: 4 }}>
                <span className="small sub">마지막 성공 백업 · {TARGET_LABEL[t.target]}</span>
                <b className="num" style={{ fontSize: 24 }}>{t.last_success ? dateTime(t.last_success) : '기록 없음'}</b>
                <Status tone={t.last_ok === false || t.stale ? 'red' : 'green'}>
                  {t.last_ok === false ? '마지막 백업 실패' : t.stale ? '24시간 넘게 성공 없음' : '정상'}
                </Status>
              </div>
            ))}
            <div className="stack" style={{ gap: 4 }}>
              <span className="small sub">원내 NAS 연결</span>
              <b style={{ fontSize: 24 }}>{h.backup.nasConnected === null ? '감시 기록 없음' : h.backup.nasConnected ? '연결됨' : '끊김'}</b>
              <Status tone={h.backup.nasConnected === false ? 'red' : h.backup.nasConnected ? 'green' : 'gray'}>
                {h.backup.nasConnected === false ? '확인 필요' : h.backup.nasConnected === null ? '아직 확인 전' : '30분마다 확인, 바뀌면 기록'}
              </Status>
            </div>
          </div>
        </section>
        {h.dataKind === 'fake' && <p className="caption">이 화면의 이름·기록은 모두 가짜 데이터입니다.</p>}
      </main>
    </>
  );
}

function OwnerCards({ pending }: { pending: number }) {
  const board = useQuery<{ staff: { clockIn: string | null }[] }>({
    queryKey: ['kiosk-board', 'owner'],
    queryFn: () => get('/api/kiosk/board'),
  });
  const present = board.data?.staff.filter((s) => s.clockIn).length;
  return (
    <>
      <div className="grid" style={{ '--min': '220px' } as React.CSSProperties}>
        <a className="card clickable stack" href="/owner/hours" style={{ textDecoration: 'none', color: 'inherit', minHeight: 160 }}>
          <span className="small sub">출근</span>
          <span className="display num">{present ?? '–'}<span style={{ fontSize: 24 }}>명</span></span>
        </a>
        <a className="card clickable stack" href="/calendar?show=pending" style={{ textDecoration: 'none', color: 'inherit', minHeight: 160 }}>
          <span className="small sub">연차 승인 대기</span>
          <span className="display num">{pending}<span style={{ fontSize: 24 }}>건</span></span>
        </a>
        <a className="card clickable stack" href="/reports/surgery" style={{ textDecoration: 'none', color: 'inherit', minHeight: 160 }}>
          <span className="small sub">오늘 수술</span>
          <span className="title-m">수술일정</span>
        </a>
        <a
          className="card clickable stack"
          href="/messenger"
          target="clinic-messenger"
          style={{ textDecoration: 'none', color: 'inherit', minHeight: 160 }}
          onClick={(e) => {
            e.preventDefault();
            window.open('/messenger', 'clinic-messenger');
          }}
        >
          <span className="small sub">새 메시지</span>
          <span className="title-m">메신저</span>
        </a>
      </div>
      <a className="card clickable" href="/reports/" style={{ textDecoration: 'none', color: 'inherit' }}>
        <b style={{ fontSize: 24 }}>보고서</b>
      </a>
    </>
  );
}

function Shortcut({ title, desc, onClick }: { title: string; desc: React.ReactNode; onClick: () => void }) {
  return (
    <button className="card clickable stack" style={{ gap: 6, padding: 24 }} onClick={onClick}>
      <b style={{ fontSize: 18 }}>{title}</b>
      <span className="small sub">{desc}</span>
    </button>
  );
}


/** 알림 순서: 빨강 → 급여일 알림(맨 위) → 나머지 */
const PAYDAY_CODES = new Set(['daily_attendance_payday', 'hourly_work_payday']);
export function warnRank(w: { level: string; code: string }): number {
  return w.level === 'red' ? 0 : PAYDAY_CODES.has(w.code) ? 1 : 2;
}
