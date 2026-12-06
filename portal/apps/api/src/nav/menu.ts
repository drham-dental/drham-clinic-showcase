// 세션·좌석 역할·저장된 순서로 메뉴를 만든다. 항목 이름은 registry 만 본다.
// 설정은 허용된 항목을 숨기거나 순서만 바꿀 수 있다. 원장 전용 항목을 다른 좌석에 줄 수 없다.
import { NAV_ITEMS, type NavItemDef, type NavLandingKind } from './registry.ts';

export type AccountRole = 'owner' | 'desk' | 'staff';
export type ReportsRole = 'lab' | 'desk' | 'staff';
export type SeatKind = NavLandingKind;

export interface NavViewer {
  role: AccountRole | null;
  reportsRole: ReportsRole | null;
  /** 로그인 없는 자리 기기(station·desk·owner). 세션 메뉴를 준다 */
  placeDevice?: boolean;
}

export interface StoredItem {
  id: string;
  visible: boolean;
}

export interface StoredNav {
  items: StoredItem[];
  landingId: string;
}

export interface MenuItemJson {
  id: string;
  label: string;
  href: string;
  activePrefixes: string[];
  target?: string;
  /** 오른쪽 톱니. 가운데 메뉴에 그리지 않는다 */
  gear?: boolean;
}

/** 저장된 옛 id. home 은 메뉴에서 빠지고, 첫 화면이었으면 메신저로 */
const LEGACY_NAV_ID: Record<string, string | null> = {
  home: null,
  leave: 'attendance',
  reports: 'management',
};

export function mapNavId(id: string): string | null {
  if (Object.prototype.hasOwnProperty.call(LEGACY_NAV_ID, id)) return LEGACY_NAV_ID[id] ?? null;
  return id;
}

export function mapStoredItems(items: readonly StoredItem[]): StoredItem[] {
  const out: StoredItem[] = [];
  const seen = new Set<string>();
  for (const row of items) {
    const id = mapNavId(row.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, visible: row.visible === true });
  }
  return out;
}

export function mapLandingId(id: string): string {
  return mapNavId(id) ?? 'messenger';
}

export interface MenuJson {
  items: MenuItemJson[];
  landing: { id: string; href: string; apply: boolean } | null;
  openMessengerTab: boolean;
}

export interface SettingsItem {
  id: string;
  label: string;
  visible: boolean;
  locked: boolean;
  ownerOnly: boolean;
  hidden: boolean;
}

export interface SettingsSeat {
  key: string;
  name: string;
  kind: SeatKind;
  reportsRole: ReportsRole | null;
  landingId: string;
  items: SettingsItem[];
}

/** 로그인 없는 일반 기기는 null(메뉴 없음). 원장·직원·데스크·지정 좌석·자리 기기는 종류가 있다 */
export function viewerKind(viewer: NavViewer): SeatKind | null {
  if (viewer.role === 'owner') return 'owner';
  if (viewer.role === 'staff' || viewer.role === 'desk') return viewer.reportsRole ? 'seat' : 'session';
  if (viewer.reportsRole) return 'seat';
  if (viewer.placeDevice) return 'session';
  return null;
}

/** 설정 화면의 좌석 종류. 원장 기본 행은 owner, reports_role 좌석은 seat, 그 밖은 session */
export function deviceKind(isOwnerDefault: boolean, reportsRole: ReportsRole | null): SeatKind {
  if (isOwnerDefault) return 'owner';
  return reportsRole ? 'seat' : 'session';
}

export function absolutize(href: string, origin: string | null | undefined): string {
  if (!origin) return href;
  if (/^https?:\/\//i.test(href)) return href;
  return `${origin.replace(/\/$/, '')}${href.startsWith('/') ? href : `/${href}`}`;
}

export function itemHref(item: NavItemDef, owner: boolean): string {
  return owner && item.ownerHref ? item.ownerHref : item.href;
}

/**
 * 이 사람이 볼 수 있는 항목. 숨김 칸은 플래그가 켜져야 하고, 원장 전용은 원장만.
 * deviceSeat 는 저장본이 없을 때의 기본 켜짐일 뿐, 원장이 켠 항목을 빼지 않는다.
 * 경영·설정(ownerOnly)과 수술일정(좌석 역할이 없을 때)은 여기서 막는다.
 */
export function allowedItems(viewer: NavViewer, showHidden: boolean, registry: readonly NavItemDef[] = NAV_ITEMS): NavItemDef[] {
  if (!viewerKind(viewer)) return [];
  const open = registry.filter((item) => showHidden || !item.hidden);
  if (viewer.role === 'owner') return open;
  return open.filter((item) => !item.ownerOnly && (!item.requiresReportsRole || viewer.reportsRole));
}

export function itemLocked(item: NavItemDef, kind: SeatKind, reportsRole: ReportsRole | null, showHidden: boolean): boolean {
  if (item.ownerOnly && kind !== 'owner') return true;
  if (item.hidden && !showHidden) return true;
  if (item.requiresReportsRole && kind !== 'owner' && !reportsRole) return true;
  return false;
}

function defaultVisible(item: NavItemDef, kind: SeatKind, showHidden: boolean): boolean {
  if (item.hidden && !showHidden) return false;
  if (kind === 'owner') return true;
  if (kind === 'seat') return item.deviceSeat === true && !item.ownerOnly && !item.hidden;
  return !item.ownerOnly && !item.requiresReportsRole && !item.hidden;
}

/** 저장본 순서 + 등록부에만 있는 새 id(원장은 켜짐, 그 밖은 꺼짐) */
export function mergeItems(
  stored: readonly StoredItem[] | null,
  kind: SeatKind,
  showHidden: boolean,
  registry: readonly NavItemDef[] = NAV_ITEMS,
): StoredItem[] {
  const known = new Set(registry.map((item) => item.id));
  const out: StoredItem[] = [];
  const seen = new Set<string>();
  const rows = stored ? mapStoredItems(stored) : null;
  if (rows) {
    for (const row of rows) {
      if (!known.has(row.id) || seen.has(row.id)) continue;
      seen.add(row.id);
      out.push({ id: row.id, visible: row.visible === true });
    }
  } else {
    for (const item of registry) {
      seen.add(item.id);
      out.push({ id: item.id, visible: defaultVisible(item, kind, showHidden) });
    }
    return out;
  }
  for (const item of registry) {
    if (seen.has(item.id)) continue;
    out.push({ id: item.id, visible: kind === 'owner' && (!item.hidden || showHidden) });
  }
  return out;
}

export function defaultLandingId(kind: SeatKind, registry: readonly NavItemDef[] = NAV_ITEMS): string {
  return registry.find((item) => item.defaultLandingFor?.includes(kind))?.id ?? registry[0]?.id ?? '';
}

function visibleIds(rows: readonly StoredItem[], kind: SeatKind, reportsRole: ReportsRole | null, showHidden: boolean, registry: readonly NavItemDef[]): string[] {
  const byId = new Map(registry.map((item) => [item.id, item]));
  return rows
    .filter((row) => {
      const item = byId.get(row.id);
      return !!item && row.visible && !itemLocked(item, kind, reportsRole, showHidden);
    })
    .map((row) => row.id);
}

export function effectiveLanding(
  rows: readonly StoredItem[],
  landingId: string | null,
  kind: SeatKind,
  reportsRole: ReportsRole | null,
  showHidden: boolean,
  registry: readonly NavItemDef[] = NAV_ITEMS,
): string {
  const visible = new Set(visibleIds(rows, kind, reportsRole, showHidden, registry));
  const wanted = landingId ? mapLandingId(landingId) : '';
  if (wanted && visible.has(wanted)) return wanted;
  const fallback = defaultLandingId(kind, registry);
  if (visible.has(fallback)) return fallback;
  return [...visible][0] ?? fallback;
}

/** 저장 전에 권한 밖 항목을 끈다. 등록부에 없는 id 는 맨 뒤에 그대로 둔다 */
export function clampConfig(
  input: { items: readonly StoredItem[]; landingId: string },
  kind: SeatKind,
  reportsRole: ReportsRole | null,
  showHidden: boolean,
  previous: readonly StoredItem[] = [],
  registry: readonly NavItemDef[] = NAV_ITEMS,
): { items: StoredItem[]; landingId: string } {
  const known = new Set(registry.map((item) => item.id));
  const byId = new Map(registry.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const items: StoredItem[] = [];
  for (const row of mapStoredItems(input.items)) {
    if (!known.has(row.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    const item = byId.get(row.id)!;
    const locked = itemLocked(item, kind, reportsRole, showHidden);
    items.push({ id: row.id, visible: locked ? false : row.visible === true });
  }
  for (const item of registry) {
    if (seen.has(item.id)) continue;
    const locked = itemLocked(item, kind, reportsRole, showHidden);
    const visible = locked ? false : kind === 'owner' && (!item.hidden || showHidden);
    items.push({ id: item.id, visible });
  }
  for (const row of previous) {
    if (known.has(row.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    items.push({ id: row.id, visible: row.visible === true });
  }
  return {
    items,
    landingId: effectiveLanding(items, mapLandingId(input.landingId), kind, reportsRole, showHidden, registry),
  };
}

export function moveItem<T>(list: readonly T[], index: number, dir: -1 | 1): T[] {
  const next = index + dir;
  if (index < 0 || next < 0 || index >= list.length || next >= list.length) return [...list];
  const copy = [...list];
  const [row] = copy.splice(index, 1);
  copy.splice(next, 0, row as T);
  return copy;
}

export function activeItemId(pathname: string, items: readonly { id: string; activePrefixes?: readonly string[] }[]): string | null {
  let best: string | null = null;
  let bestLen = -1;
  for (const item of items) {
    for (const prefix of item.activePrefixes ?? []) {
      const hit = prefix === '/' ? pathname === '/' : pathname === prefix || (pathname.startsWith(prefix) && pathname.charAt(prefix.length) === '/');
      if (hit && prefix.length > bestLen) {
        best = item.id;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}

export function buildMenu(
  viewer: NavViewer,
  stored: StoredNav | null,
  opts: {
    showHidden: boolean;
    hasStoredRow: boolean;
    origin?: string | null;
    registry?: readonly NavItemDef[];
  },
): MenuJson | null {
  const kind = viewerKind(viewer);
  if (!kind) return null;
  const registry = opts.registry ?? NAV_ITEMS;
  const configKind: SeatKind = viewer.role === 'owner' ? 'owner' : viewer.reportsRole ? 'seat' : 'session';
  const allowed = new Set(allowedItems(viewer, opts.showHidden, registry).map((item) => item.id));
  const rows = mergeItems(stored?.items ?? null, configKind, opts.showHidden, registry);
  const byId = new Map(registry.map((item) => [item.id, item]));
  const owner = viewer.role === 'owner';
  // 로그인하지 않은 자리 기기: 사람이 정해져야 쓸 수 있는 항목(근태)은 **기본으로** 그리지 않는다(리뷰 1-15, PR-2).
  // 원장이 그 자리 메뉴를 저장해 직접 켠 경우(저장본 있음)는 원장 설정을 따른다.
  const hideLoginOnly = viewer.role === null && !stored;
  const items: MenuItemJson[] = [];
  for (const row of rows) {
    if (!row.visible || !allowed.has(row.id)) continue;
    const def = byId.get(row.id);
    if (!def) continue;
    if (hideLoginOnly && def.loginRequired) continue;
    const href = absolutize(itemHref(def, owner), opts.origin);
    const item: MenuItemJson = { id: def.id, label: def.label, href, activePrefixes: def.activePrefixes };
    if (def.openInNamedTab) item.target = def.openInNamedTab;
    if (def.gear) item.gear = true;
    items.push(item);
  }
  const landingId = effectiveLanding(rows, stored?.landingId ?? null, configKind, viewer.reportsRole, opts.showHidden, registry);
  const landingDef = landingId ? byId.get(landingId) : undefined;
  const landingVisible = items.some((item) => item.id === landingId);
  const landing = landingDef && landingVisible
    ? { id: landingDef.id, href: absolutize(itemHref(landingDef, owner), opts.origin), apply: true }
    : null;
  const messenger = items.find((item) => item.target);
  return {
    items,
    landing,
    openMessengerTab: !!messenger && landing?.id !== messenger.id,
  };
}

export function buildSettingsSeat(
  seat: { key: string; name: string; kind: SeatKind; reportsRole: ReportsRole | null },
  stored: StoredNav | null,
  showHidden: boolean,
  registry: readonly NavItemDef[] = NAV_ITEMS,
): SettingsSeat {
  const rows = mergeItems(stored?.items ?? null, seat.kind, showHidden, registry);
  const byId = new Map(registry.map((item) => [item.id, item]));
  const items: SettingsItem[] = [];
  for (const row of rows) {
    const def = byId.get(row.id);
    if (!def) continue;
    const locked = itemLocked(def, seat.kind, seat.reportsRole, showHidden);
    items.push({
      id: def.id,
      label: def.label,
      visible: locked ? false : row.visible,
      locked,
      ownerOnly: def.ownerOnly,
      hidden: def.hidden,
    });
  }
  const landingRows = items.map((item) => ({ id: item.id, visible: item.visible }));
  return {
    ...seat,
    landingId: effectiveLanding(landingRows, stored?.landingId ?? null, seat.kind, seat.reportsRole, showHidden, registry),
    items,
  };
}

/** 메신저 출처가 이 요청과 다를 때만 그 출처를 돌려준다. 같거나 비어 있으면 null(같은 출처) */
export function navCorsOrigin(requestOrigin: string | undefined, messengerOrigin: string | null, requestHost: string | undefined): string | null {
  if (!requestOrigin || !messengerOrigin || requestOrigin !== messengerOrigin) return null;
  try {
    if (requestHost && new URL(requestOrigin).host === requestHost) return null;
  } catch {
    return null;
  }
  return messengerOrigin;
}

export function parseStoredItems(value: unknown): StoredItem[] {
  if (!Array.isArray(value)) return [];
  const out: StoredItem[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object') continue;
    const id = (row as { id?: unknown }).id;
    if (typeof id !== 'string' || id.length === 0 || id.length > 80) continue;
    out.push({ id, visible: (row as { visible?: unknown }).visible === true });
  }
  return out;
}
