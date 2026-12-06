// Windows 알림·잠금 화면·화면 위 띠에 실리는 문장. 이름·전화·보고 본문을 넣지 않는다.
import type { AlertItem } from '../alert/AlertCenter';

export const DENTWEB_ALERT_BODY = '원장 화면에서 확인';

const SAFE_TITLES = new Set([
  '덴트웹 일일 요약',
  '덴트웹 주간 요약',
  '덴트웹 월간 요약',
  '덴트웹 기공 요약',
  '덴트웹 미내원 명단',
  '덴트웹 리콜 명단',
]);

export function dentwebAlert(e: { id: string; title: string }): AlertItem {
  return {
    id: `dentweb:${e.id}`,
    title: SAFE_TITLES.has(e.title) ? e.title : '덴트웹 보고',
    body: DENTWEB_ALERT_BODY,
    level: 'normal',
  };
}
