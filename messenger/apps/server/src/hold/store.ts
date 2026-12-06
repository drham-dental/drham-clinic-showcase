// 체어 '진료 중 · 정리 금지' 표시(원장님 2026-11-02 14:43). 환자가 컨택·애딩 중 대기실에 가 있을 때 체어를 정리하지 않게.
// 메신저 서버 메모리에만 둔다(포털 표 없음 — 메신저 서버는 DDL 을 돌리지 않는다). 열쇠 = 체어 이름(원장 설정 chairs).
//   - 원장님 2026-11-02 18:30: 그 체어 동선의 환자 이름·접수 메모를 켤 때 복사해 둔다(없으면 이름 없는 안내). 로그·낱말 학습에는 넣지 않는다.
//   - 매일 자정(Asia/Seoul)이 지나면 모두 지운다(원장 동선과 같은 규칙).
//   - 서버를 다시 켜면 사라진다. 표가 필요하면 docs/requests/chair-hold-table.md(포털에 요청할 표 초안).
import { clinicDay } from '../todo/store.js';

export type HoldPatient = { patientName: string; note: string };
export type ChairHold = { chair: string; since: string } & Partial<HoldPatient>;
type Entry = { since: number; day: string; patient: HoldPatient | null };
const view = (chair: string, h: Entry): ChairHold => ({ chair, since: new Date(h.since).toISOString(), ...(h.patient ?? {}) });

export class ChairHoldStore {
  private holds = new Map<string, Entry>();
  constructor(private readonly now: () => number = Date.now) {}

  /** 켜기. 이미 켜져 있으면 처음 시각을 그대로 둔다(두 번 눌러도 한 건) */
  /** 이미 켜져 있는데 환자를 몰랐으면 이번에 찾은 환자를 채운다(changed=true) */
  set(chair: string, patient: HoldPatient | null = null): { hold: ChairHold; created: boolean; changed: boolean } {
    this.purgeIfNewDay();
    const prev = this.holds.get(chair);
    if (prev) {
      const fill = !prev.patient && !!patient;
      if (fill) prev.patient = patient;
      return { hold: view(chair, prev), created: false, changed: fill };
    }
    const t = this.now();
    const e: Entry = { since: t, day: clinicDay(t), patient };
    this.holds.set(chair, e);
    return { hold: view(chair, e), created: true, changed: true };
  }

  /** 끄기. 꺼져 있었으면 false */
  clear(chair: string): boolean {
    return this.holds.delete(chair);
  }

  list(): ChairHold[] {
    this.purgeIfNewDay();
    return [...this.holds].sort((a, b) => a[1].since - b[1].since).map(([chair, h]) => view(chair, h));
  }

  /** 오늘이 아닌 표시를 지운다. 지운 수 */
  purgeIfNewDay(): number {
    const today = clinicDay(this.now());
    let n = 0;
    for (const [c, h] of this.holds) if (h.day !== today) { this.holds.delete(c); n++; }
    return n;
  }
}
