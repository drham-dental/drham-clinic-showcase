// 원장 개인 로그인만. 기기 종류(원장실 PC)나 화면에서 버튼을 숨기는 것으로 대신하지 않는다.
import type { Viewer } from '../chat/identity.js';
import { ChatError } from '../chat/store.js';

export function isOwnerDelivery(viewer: Viewer): boolean {
  return viewer.person?.role === 'owner';
}

export function assertOwnerDelivery(viewer: Viewer): void {
  if (!isOwnerDelivery(viewer)) throw new ChatError(403, 'owner_only', '원장님만 볼 수 있습니다.');
}
