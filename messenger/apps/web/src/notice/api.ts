// 공지 API(M3, S6). 사람이 직접 연 화면·누른 버튼만 세션 연장(GET 은 interaction 일 때만 머리글), 실시간 알림 뒤 다시 읽기는 백그라운드.
import { call } from '../chat/api';

export type Notice = {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  authorLabel: string;
  createdAt: string;
  archivedAt: string | null;
  replacesId: string | null;
  ackedHereAt: string | null;
  acks: { acked: number; total: number };
};

export type NoticeList = { notices: Notice[]; unacked: number; canWrite: boolean };

export type NoticeAckPlace = { deviceId: string; location: string; purpose: 'station' | 'desk' | 'owner'; ackedAt: string | null };

export type NoticeDraft = { title: string; body: string; pinned: boolean; clientId: string; confirmSensitive?: boolean; replacesId?: string };

export const noticeApi = {
  list: (opts: { archived?: boolean; interaction?: boolean } = {}) =>
    call<NoticeList>('GET', `/notices${opts.archived ? '?archived=1' : ''}`, { interaction: opts.interaction ?? false }),
  post: (d: NoticeDraft) => call<{ notice: Notice }>('POST', '/notices', { body: d }).then((r) => r.notice),
  ack: (id: string) => call<{ notice: Notice }>('POST', `/notices/${id}/ack`).then((r) => r.notice),
  pin: (id: string, pinned: boolean) => call<{ notice: Notice }>('POST', `/notices/${id}/pin`, { body: { pinned } }).then((r) => r.notice),
  archive: (id: string) => call<{ notice: Notice }>('POST', `/notices/${id}/archive`).then((r) => r.notice),
  acks: (id: string) => call<{ notice: Notice; places: NoticeAckPlace[] }>('GET', `/notices/${id}/acks`, { interaction: true }),
};
