// 원장 설정: 자동 출석 켜기, 1분·10분 범위 추가·수정·삭제.
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { put } from '../lib/api';
import { useToast } from '../lib/session';

interface Range { start: string; end: string }
interface Schedule { ranges: { '1'?: Range[]; '10'?: Range[] } }
type SettingRow = { key: string; value: unknown };

const EMPTY: Schedule = { ranges: { 1: [], 10: [] } };

export function LanSettings({ settings }: { settings: SettingRow[] }) {
  const savedOn = settings.find((s) => s.key === 'lan_attendance_enabled')?.value === true;
  const saved = (settings.find((s) => s.key === 'lan_attendance_schedule')?.value as Schedule | undefined) ?? EMPTY;
  const savedJson = JSON.stringify(saved);
  const [on, setOn] = useState(savedOn);
  const [ranges, setRanges] = useState<Schedule>(normalize(saved));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  useEffect(() => setOn(savedOn), [savedOn]);
  useEffect(() => setRanges(normalize(JSON.parse(savedJson) as Schedule)), [savedJson]);
  if (!settings.some((s) => s.key === 'lan_attendance_enabled')) return null;

  const edit = (interval: '1' | '10', index: number, field: 'start' | 'end', value: string) => {
    const next = structuredClone(ranges);
    next.ranges[interval]![index]![field] = value;
    setRanges(next);
  };
  const add = (interval: '1' | '10') => {
    const next = structuredClone(ranges);
    next.ranges[interval] = [...(next.ranges[interval] ?? []), { start: '', end: '' }];
    setRanges(next);
  };
  const remove = (interval: '1' | '10', index: number) => {
    const next = structuredClone(ranges);
    next.ranges[interval] = (next.ranges[interval] ?? []).filter((_, i) => i !== index);
    setRanges(next);
  };
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      const schedule = {
        ranges: {
          1: (ranges.ranges['1'] ?? []).map((r) => ({ start: r.start.trim(), end: r.end.trim() })),
          10: (ranges.ranges['10'] ?? []).map((r) => ({ start: r.start.trim(), end: r.end.trim() })),
        },
      };
      await put('/api/settings/lan_attendance_schedule', { value: schedule });
      await put('/api/settings/lan_attendance_enabled', { value: on });
      await qc.invalidateQueries({ queryKey: ['settings'] });
      toast('자동 출석을 저장했습니다.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack lg" aria-label="자동 출석">
      <div className="row between">
        <h2 className="card-title" style={{ margin: 0 }}>자동 출석</h2>
        <div className="seg" role="radiogroup" aria-label="자동 출석">
          <button role="radio" aria-checked={!on} className={!on ? 'on' : ''} onClick={() => setOn(false)}>꺼짐</button>
          <button role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => setOn(true)}>켜짐</button>
        </div>
      </div>
      {(['1', '10'] as const).map((interval) => (
        <div key={interval} className="stack" style={{ gap: 8 }}>
          <b>{interval}분</b>
          {(ranges.ranges[interval] ?? []).map((r, i) => (
            <div key={i} className="row" style={{ gap: 8 }}>
              <input className="input" aria-label={`${interval}분 시작 ${i + 1}`} value={r.start} onChange={(e) => edit(interval, i, 'start', e.target.value)} style={{ maxWidth: 110 }} />
              <span>–</span>
              <input className="input" aria-label={`${interval}분 끝 ${i + 1}`} value={r.end} onChange={(e) => edit(interval, i, 'end', e.target.value)} style={{ maxWidth: 110 }} />
              <button className="btn text" onClick={() => remove(interval, i)}>삭제</button>
            </div>
          ))}
          <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => add(interval)}>추가</button>
        </div>
      ))}
      {error && <div className="memo">{error}</div>}
      <button className="btn primary" disabled={busy} onClick={save}>자동 출석 저장</button>
    </section>
  );
}

function normalize(s: Schedule): Schedule {
  return { ranges: { 1: [...(s.ranges?.['1'] ?? [])], 10: [...(s.ranges?.['10'] ?? [])] } };
}
