// 남은 연차 표시(2026-10-28 원장님): 큰 글씨 '남은 연차 N일', 아래 작은 글씨 '올해 T일 중 U일 사용'.
// 'N/T' 빗금 표기는 날짜처럼 보여 쓰지 않는다. 반차는 .5, 앞당겨 쓴 연차(음수)는 −로.
import { daysNumber } from '../lib/format';

export interface LeaveSummary {
  granted: { minutes: number };
  used: { minutes: number };
  accruingSoFar: boolean;
}

/** 일수 글자(음수는 진짜 빼기 기호 −) */
export function dayCount(minutes: number, dayMinutes: number | null | undefined): string {
  const v = daysNumber(Math.abs(minutes), dayMinutes);
  return minutes < 0 ? `−${v}` : v;
}

/** 작은 글씨 한 줄: '올해 18일 중 14일 사용' / 1년 미만은 '지금까지 생긴 5일 중 2일 사용' */
export function usageLine(s: LeaveSummary, dayMinutes: number | null | undefined): string {
  const lead = s.accruingSoFar ? '지금까지 생긴' : '올해';
  return `${lead} ${dayCount(s.granted.minutes, dayMinutes)}일 중 ${dayCount(s.used.minutes, dayMinutes)}일 사용`;
}

export function balanceTexts(remainingMinutes: number, s: LeaveSummary | undefined, dayMinutes: number | null | undefined) {
  return {
    big: `남은 연차 ${dayCount(remainingMinutes, dayMinutes)}일`,
    small: s ? usageLine(s, dayMinutes) : null,
    advance: remainingMinutes < 0 ? `앞당겨 쓴 ${dayCount(-remainingMinutes, dayMinutes)}일은 다음 연차에서 빠집니다` : null,
  };
}

export function BalanceBlock({
  remainingMinutes,
  summary,
  dayMinutes,
  compact,
}: {
  remainingMinutes: number;
  summary?: LeaveSummary;
  dayMinutes: number | null | undefined;
  compact?: boolean;
}) {
  const t = balanceTexts(remainingMinutes, summary, dayMinutes);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <span className={compact ? 'title-m num' : 'display num'} style={compact ? undefined : { fontSize: 'clamp(32px, 6vw, 48px)' }}>
        {t.big}
      </span>
      {t.small && <span className="sub small">{t.small}</span>}
      {t.advance && (
        <span className="caption" style={{ color: 'var(--amber-700, #b45309)' }}>
          {t.advance}
        </span>
      )}
    </div>
  );
}
