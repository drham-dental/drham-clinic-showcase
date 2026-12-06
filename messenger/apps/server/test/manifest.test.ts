// 매니페스트 scope / 는 start_url·매니페스트 URL 과 같은 출처이고, start_url 은 scope 안이다.
// id 는 예전에 start_url 로 잡히던 /messenger/ 와 같게 두어 설치된 앱이 갈라지지 않게 한다.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../web/public/manifest.webmanifest'), 'utf8'),
) as {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: { src: string; type: string }[];
};

describe('manifest', () => {
  it('scope 는 /, 이름은 닥터함치과, id 는 /messenger/ 로 고정', () => {
    expect(manifest.scope).toBe('/');
    expect(manifest.name).toBe('닥터함치과');
    expect(manifest.short_name).toBe('닥터함치과');
    expect(manifest.id).toBe('/messenger/');
    expect(manifest.start_url).toBe('/messenger/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#1E2A4A');
    expect(manifest.background_color).toBe('#F7F8FB');
    expect(manifest.icons[0]).toMatchObject({ src: 'icon.svg', type: 'image/svg+xml' });
  });

  it('scope 와 start_url 은 매니페스트와 같은 출처이고 start_url 은 scope 안이다', () => {
    const origin = 'https://192.0.2.10';
    const manifestUrl = new URL('/messenger/manifest.webmanifest', origin);
    const scope = new URL(manifest.scope, manifestUrl);
    const start = new URL(manifest.start_url, manifestUrl);
    const id = new URL(manifest.id, manifestUrl);
    expect(scope.origin).toBe(origin);
    expect(start.origin).toBe(origin);
    expect(id.href).toBe(`${origin}/messenger/`);
    expect(start.href.startsWith(scope.href)).toBe(true);
    expect(manifestUrl.href.startsWith(scope.href)).toBe(true);
  });
});
