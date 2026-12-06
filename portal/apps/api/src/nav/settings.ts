// 오른쪽 톱니(/settings)가 여는 설정 목록. 줄을 더하려면 이 배열에 한 줄만 넣는다.
// external 이면 주소로 바로 이동한다(iframe·JSON 없음). 원장만 목록을 받는다.
//
// 메신저 앱 기준 경로는 /messenger 다.
//   ops/caddy/messenger-on.caddy 가 /messenger 를 messenger:3000 으로 넘긴다.
//   메신저 설정은 /messenger/settings.
// 수술일정·기공은 덴트웹 브리지다. Caddy(ops/caddy/reports-on.caddy)가 /reports* 를
//   forward_auth /api/reports/gate 뒤에 소켓으로 넘긴다. 원장 세션만 role=owner 단언을 받는다.
//   수술일정 설정 /reports/settings/surgery
//   기공 설정     /reports/settings/lab

export const MESSENGER_BASE = '/messenger';

export interface SettingsRow {
  key: string;
  title: string;
  href: string;
  /** true면 다른 앱으로 문서 이동. false면 이 포털 화면(/settings/<key>) */
  external: boolean;
  group: '공통' | '메뉴';
}

export const SETTINGS_ROWS: readonly SettingsRow[] = [
  { key: 'portal', title: '공통', href: '/settings/portal', external: false, group: '공통' },
  { key: 'attendance', title: '근태', href: '/settings/attendance', external: false, group: '메뉴' },
  { key: 'messenger-portal', title: '메신저 보관', href: '/settings/messenger', external: false, group: '메뉴' },
  { key: 'messenger', title: '메신저', href: `${MESSENGER_BASE}/settings`, external: true, group: '메뉴' },
  { key: 'surgery', title: '수술일정', href: '/reports/settings/surgery', external: true, group: '메뉴' },
  { key: 'lab', title: '기공', href: '/reports/settings/lab', external: true, group: '메뉴' },
];

export function settingsRow(key: string): SettingsRow | undefined {
  return SETTINGS_ROWS.find((row) => row.key === key || (!row.external && row.href === `/settings/${key}`));
}

/** 원장실로 보이던 기기. purpose owner, 또는 이름·위치가 원장실/원장실 PC.
 *  core.fold_owner_office_nav 와 같은 기준. 기기 행은 남기고 메뉴 자리만 원장으로 본다. */
export function isOwnerOfficeDevice(device: { purpose: string; name: string; location?: string | null }): boolean {
  if (device.purpose === 'owner') return true;
  const keys = [officeKey(device.name), officeKey(device.location)];
  return keys.some((key) => key === '원장실' || key === '원장실pc');
}

function officeKey(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(/\s+/g, '');
}
