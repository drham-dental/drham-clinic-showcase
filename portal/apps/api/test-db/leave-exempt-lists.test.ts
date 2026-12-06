// 연차 없음 직원은 연차 화면 목록·진료실 PC 로그인 이름에서 빠지고, 출퇴근·메신저용 기본 목록에는 남는다.
// 남은 연차 표시용 요약(올해 T일 중 U일 사용). 가짜 직원·가짜 날짜만 사용.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let station: { id: string; cookie: string };
let kiosk: { id: string; cookie: string };

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  station = await h.device('station');
  kiosk = await h.device('kiosk');
});
afterAll(async () => {
  await h?.close();
});

const today = () => seoulToday(h.clock());
function pastWeekday(minAgo: number): string {
  for (let i = minAgo; ; i++) {
    const x = addDaysIso(today(), -i);
    const w = new Date(`${x}T00:00:00Z`).getUTCDay();
    if (w >= 1 && w <= 5) return x;
  }
}
const names = (r: { body: { staff: { name: string }[] } }) => r.body.staff.map((s) => s.name);

describe('연차 없음 직원 목록 제외', () => {
  it('진료실 PC 로그인(for=leave)·연차 화면 직원 목록에서 빠지고, 기본 목록(출퇴근·메신저)에는 남는다', async () => {
    const keep = await h.addStaff('가짜보통L', {
      hire: addDaysIso(today(), -800),
    });
    const ex = await h.addStaff('가짜일당L', {
      hire: addDaysIso(today(), -800),
    });
    const gone = await h.addStaff('가짜퇴사L', {
      hire: addDaysIso(today(), -800),
    });
    expect(
      (
        await h.call('PATCH', `/api/staff/${ex.staffId}`, {
          cookie: ownerCookie,
          body: { leaveExempt: true },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call('POST', `/api/staff/${gone.staffId}/retire`, {
          cookie: ownerCookie,
          body: { lastWorkDate: addDaysIso(today(), -10) },
        })
      ).status,
    ).toBeLessThan(300);

    const leaveBoard = await h.call('GET', '/api/kiosk/board?for=leave', {
      cookie: station.cookie,
    });
    expect(leaveBoard.status).toBe(200);
    expect(names(leaveBoard)).toContain('가짜보통L');
    expect(names(leaveBoard)).not.toContain('가짜일당L');
    expect(names(leaveBoard)).not.toContain('가짜퇴사L');

    const allBoard = await h.call('GET', '/api/kiosk/board', {
      cookie: kiosk.cookie,
    });
    expect(names(allBoard)).toContain('가짜일당L');
    expect(names(allBoard)).not.toContain('가짜퇴사L');

    const leaveList = await h.call('GET', '/api/staff?leave=1', {
      cookie: ownerCookie,
    });
    expect(names(leaveList)).toContain('가짜보통L');
    expect(names(leaveList)).not.toContain('가짜일당L');
    const all = await h.call('GET', '/api/staff', { cookie: ownerCookie });
    expect(names(all)).toContain('가짜일당L');
    expect(all.body.staff.find((s: { name: string }) => s.name === '가짜일당L').leave_exempt).toBe(true);
    expect(keep.staffId).toBeTruthy();
  });

  it('잘못된 for 값은 400', async () => {
    expect(
      (
        await h.call('GET', '/api/kiosk/board?for=x', {
          cookie: station.cookie,
        })
      ).status,
    ).toBe(400);
  });
});

describe('남은 연차 요약', () => {
  it('올해 생긴 연차 중 쓴 날(반차 .5 포함)', async () => {
    const s = await h.addStaff('가짜요약A', {
      hire: addDaysIso(today(), -800),
    });
    for (const [date, unit] of [
      [pastWeekday(3), 'full'],
      [pastWeekday(10), 'half_am'],
    ] as const) {
      expect(
        (
          await h.call('POST', '/api/leave/past-entries', {
            cookie: ownerCookie,
            body: { staffId: s.staffId, date, unit },
          })
        ).status,
      ).toBeLessThan(300);
    }
    const l = (
      await h.call('GET', `/api/leave/staff/${s.staffId}`, {
        cookie: ownerCookie,
      })
    ).body.leave;
    expect(l.summary.used.minutes).toBe(720);
    expect(l.summary.granted.minutes).toBe(l.remaining.minutes + 720);
    expect(l.summary.granted.minutes).toBeGreaterThan(0);
    expect(l.summary.accruingSoFar).toBe(false);
  });

  it('앞당겨 쓴 연차: 남은 연차가 음수, 쓴 날은 1일, 1년 미만이라 지금까지 생긴 기준', async () => {
    const s = await h.addStaff('가짜요약B', { hire: addDaysIso(today(), -20) });
    const r = await h.call('POST', '/api/leave/past-entries', {
      cookie: ownerCookie,
      body: {
        staffId: s.staffId,
        date: pastWeekday(3),
        unit: 'full',
        advance: true,
      },
    });
    expect(r.status).toBeLessThan(300);
    const l = (
      await h.call('GET', `/api/leave/staff/${s.staffId}`, {
        cookie: ownerCookie,
      })
    ).body.leave;
    expect(l.remaining.minutes).toBe(-480);
    expect(l.summary.used.minutes).toBe(480);
    expect(l.summary.granted.minutes).toBe(0);
    expect(l.summary.accruingSoFar).toBe(true);
  });
});
