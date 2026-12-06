/** 실시간 연결이 다시 붙었을 때. 끊긴 동안 놓친 변경을 한 번 채운다. */
export const RESYNC_EVENT = 'messenger:resync';
/** 할 일·동선·접수가 바뀜 */
export const TODO_EVENT = 'todo.changed';
/** 공지가 바뀜 */
export const NOTICE_EVENT = 'notice.changed';
/** 메시지가 생기거나 지워짐(안 읽은 수) */
export const MESSAGE_EVENT = 'messenger:message';
