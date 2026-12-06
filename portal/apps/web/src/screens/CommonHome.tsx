// 공통 첫 화면. 메신저·할 일을 크게, 연차는 바로가기, 보고서·기공 통계는 서버가 원장에게만 준 주소일 때만.
// 재고 칸은 응답에 있어도 그리지 않는다(앱이 배포되지 않음).
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { ErrorBox, Header, Loading } from '../components/ui';
import type { PortalHome } from './portal-home-view';
import { launcherTiles, type LauncherTile } from './portal-home-view';

export function CommonHome() {
  const q = useQuery<PortalHome>({ queryKey: ['portal-home'], queryFn: () => get('/api/portal/home') });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const tiles = launcherTiles(q.data!);
  const large = tiles.filter((t) => t.large);
  const small = tiles.filter((t) => !t.large);
  return (
    <>
      <Header title="처음 화면" back={false} />
      <main className="page">
        <div>
          <h1 className="title-l">메신저와 할 일</h1>
          <p className="sub" style={{ margin: 0 }}>대화와 오늘 할 일은 원내 메신저에서 이어 합니다.</p>
        </div>
        <div className="grid" style={{ '--min': '260px' } as React.CSSProperties}>
          {large.filter((t) => !ownerTile(t.id)).map((t) => (
            <TileLink key={t.id} tile={t} />
          ))}
        </div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          {small.map((t) => (
            <a key={t.id} className="btn secondary" href={t.href} style={{ textDecoration: 'none' }}>{t.title}</a>
          ))}
        </div>
        {large.filter((t) => ownerTile(t.id)).map((t) => (
          <TileLink key={t.id} tile={t} wide />
        ))}
      </main>
    </>
  );
}

function ownerTile(id: LauncherTile['id']): boolean {
  return id === 'reports' || id === 'lab';
}

function TileLink({ tile, wide }: { tile: LauncherTile; wide?: boolean }) {
  const tone = tile.id === 'messenger' ? 'deep' : 'navy';
  return (
    <a
      className={`tile ${tone}`}
      href={tile.href}
      data-tile={tile.id}
      style={{ textDecoration: 'none', color: '#fff', ...(wide ? { gridColumn: '1 / -1' } : {}) }}
    >
      <span className="label">{tile.title}</span>
      <span className="desc">{tile.desc}</span>
    </a>
  );
}
