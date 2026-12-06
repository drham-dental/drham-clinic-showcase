// 서울 시각까지 남은 밀리초. 오늘 그 시각이 지났으면 다음 날.
export function msUntilSeoul(hour: number, minute: number, now = Date.now()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(now));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const cur = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  let target = Date.UTC(n('year'), n('month') - 1, n('day'), hour, minute, 0);
  if (cur >= target) target = Date.UTC(n('year'), n('month') - 1, n('day') + 1, hour, minute, 0);
  return Math.max(0, target - cur);
}
