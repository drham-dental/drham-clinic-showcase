import { useNavigate, useParams } from 'react-router';
import { Header } from '../components/ui';
import { useMe } from '../lib/session';
import { LanPhone } from './LanPhone';
export function LanPhonePage() {
  const { id } = useParams();
  const nav = useNavigate();
  const owner = useMe().data?.account?.role === 'owner';
  if (!id) return null;
  return (
    <>
      <Header title="휴대폰" back={() => nav('/owner/staff')} />
      <main className="page">
        <LanPhone staffId={id} editable={owner} />
      </main>
    </>
  );
}
