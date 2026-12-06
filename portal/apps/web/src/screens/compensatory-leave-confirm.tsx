// 연차를 넣기 전에, 그 주 보상반차가 있으면 한 번 묻는다. 보류하면 아무것도 저장하지 않는다.
import { useState } from 'react';
import { get } from '../lib/api';
import { Modal } from '../components/ui';

interface Preview {
  kind: 'used' | 'future' | null;
  message: string | null;
}

async function preview(staffId: string | undefined, dates: string[]): Promise<string | null> {
  let used: string | null = null;
  let future: string | null = null;
  for (const date of dates) {
    const q = staffId ? `staffId=${encodeURIComponent(staffId)}&date=${date}` : `date=${date}`;
    const r = await get<Preview>(`/api/leave/compensatory-week?${q}`);
    if (r.kind === 'used' && r.message) used = r.message;
    else if (r.kind === 'future' && r.message && !future) future = r.message;
  }
  return used ?? future;
}

export function useCompLeaveConfirm() {
  const [ask, setAsk] = useState<{ message: string; resolve: (ok: boolean) => void } | null>(null);
  const confirmIfNeeded = async (staffId: string | undefined, dates: string[]) => {
    const message = await preview(staffId, dates);
    if (!message) return true;
    return new Promise<boolean>((resolve) => setAsk({ message, resolve }));
  };
  const close = (ok: boolean) => {
    ask?.resolve(ok);
    setAsk(null);
  };
  const dialog = ask ? (
    <Modal onClose={() => close(false)}>
      <p style={{ marginTop: 0 }}>{ask.message}</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" onClick={() => close(true)}>그래도 연차 신청</button>
        <button className="btn" onClick={() => close(false)}>보류</button>
      </div>
    </Modal>
  ) : null;
  return { confirmIfNeeded, dialog };
}
