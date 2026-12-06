// 원장만. 이번 달부터 다음 해 말까지 진료일이 20일 이하인 달.
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';

export function ClinicDayWarning() {
  const q = useQuery<{ months: { label: string }[] }>({
    queryKey: ['clinic-days'],
    queryFn: () => get('/api/calendar/clinic-days'),
  });
  if (!q.data?.months.length) return null;
  return (
    <section className="card stack" aria-label="진료일이 적은 달">
      <h2 className="card-title" style={{ margin: 0 }}>진료일이 20일 이하인 달</h2>
      {q.data.months.map((m) => (
        <div key={m.label}>{m.label}</div>
      ))}
    </section>
  );
}
