/** 체크한 할 일의 화면 문구. 원문은 서버에 그대로 둔다. */
export function doneLabel(text: string): string {
  const t = text.trim();
  const m = /^(.*?)(?:해주세요|하기)\s*$/.exec(t);
  if (m?.[1]?.trim()) return `${m[1].trim()} 완료`;
  return `${t}·완료`;
}
