/** 포털 톱니에서 여는 메신저 설정. /messenger/settings 와 끝 슬래시만. */
export function isMessengerSettingsPath(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '') || '/';
  return p === '/messenger/settings';
}
