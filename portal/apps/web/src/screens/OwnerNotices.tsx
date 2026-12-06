// 원장 알림. 공휴일이 새로 들어오거나, 휴진으로 진료일이 20일 이하가 되면 뜬다.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';

interface Notice {
  id: string;
  message: string;
}

export function OwnerNotices() {
  const qc = useQueryClient();
  const q = useQuery<{ notices: Notice[] }>({ queryKey: ['owner-notices'], queryFn: () => get('/api/owner/notices') });
  if (q.isError || !q.data?.notices.length) return null;
  const ack = async (id: string) => {
    await post(`/api/owner/notices/${id}/ack`);
    await qc.invalidateQueries({ queryKey: ['owner-notices'] });
  };
  return (
    <div className="memo" role="status" aria-label="원장 알림">
      {q.data.notices.map((n) => (
        <div key={n.id} className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span>{n.message}</span>
          <button className="btn" onClick={() => ack(n.id)}>확인</button>
        </div>
      ))}
    </div>
  );
}
