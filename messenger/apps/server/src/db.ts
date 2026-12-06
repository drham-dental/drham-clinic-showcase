// DB 연결(Kysely + pg). 메신저는 DB 역할 messenger_app 으로만 접속한다.
// core 표는 직접 읽지 않고 포털이 열어 준 뷰·함수만 쓴다(docs/portal-schema/0008).
import { type ColumnType, Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { Config } from './config.js';
import type { DisplayQueueItem } from './routes/display.js';

type Generated<T> = ColumnType<T, T | undefined, T>;
/** 읽기만(넣기·고치기 권한 없음) */
type ReadOnly<T> = ColumnType<T, never, never>;

/** 메신저가 읽고 쓸 수 있는 표·뷰(포털 마이그레이션 사본 기준). M2 표는 0021/0022. 권한이 없는 칸은 never 로 막는다 */
export interface Database {
  'messenger.v_queue_display': DisplayQueueItem;
  'messenger.v_place_directory': { device_id: string; location: string; purpose: 'station' | 'desk' | 'owner' };
  /**
   * 1:1 상대·보낸 사람 표시(0022). display_name = 화면에 그대로 쓰는 최종 문자열(접두어 '팀장'·'데스크' + 이름, 또는 '보존과 원장' 같은 표시 이름,
   * 직원 없는 원장 계정은 '대표원장'). job_title 은 포털 설정 messenger_directory_show_job_title 이 켜졌을 때만 값(기본 NULL)
   */
  'messenger.v_person_directory': { person_id: string; name: string; display_prefix: string | null; display_name: string; job_title: string | null };
  'messenger.channel': {
    id: Generated<string>; key: string; name: string; post_policy: 'all' | 'owner_desk'; sort_order: number;
    created_at: Generated<Date>; archived_at: Date | null;
  };
  // device_id → core.device(id) 외래키(0021/0022): 실제 기기 id 만 넣는다
  'messenger.channel_device': { channel_id: string; device_id: string; notify_level: number; created_at: Generated<Date> };
  'messenger.conversation': {
    id: Generated<string>; kind: 'channel' | 'place' | 'direct'; channel_id: string | null;
    a_kind: 'place' | 'person' | null; a_id: string | null; b_kind: 'place' | 'person' | null; b_id: string | null;
    created_at: Generated<Date>; last_message_at: Date | null;
  };
  'messenger.message': {
    id: Generated<string>; conversation_id: string; sender_kind: 'place' | 'person' | 'system';
    sender_device_id: string | null; sender_person_id: string | null; sender_account_id: string | null; sender_label: string;
    body: string | null; sensitive_confirmed: Generated<boolean>; client_id: string | null;
    created_at: Generated<Date>; deleted_at: Date | null;
    /**
     * 보관 기한 — 포털 기본값 messenger.message_purge_after_default()가 넣는 순간의 설정으로 정한다(0022: 90일 또는 영구 보관 = NULL).
     * 메신저는 넣지도 고치지도 못한다(0021/0022 칸 단위 권한). NULL = 무기한.
     * 지우기(M11)는 반드시 `DELETE … WHERE purge_after <= now()` 만 — COALESCE·IS NULL 을 쓰면 영구 보관 메시지가 지워질 수 있다
     */
    purge_after: ReadOnly<Date | null>;
  };
  /**
   * 공지(포털 0023). 고치지 않음: 고정 켜기·끄기, 내리기(한 번)만. 내린 시각 archived_at 은 DB 시각(앱은 sql`now()`, 트리거가 now() 로 덮어씀).
   * created_at·purge_after(내린 뒤 1년, 트리거)는 넣지 못한다. 지우기(M11)는 purge_after <= now() 만 — RLS 가 그 밖 행은 0행으로 막는다
   */
  'messenger.notice': {
    id: Generated<string>; title: ColumnType<string, string, never>; body: ColumnType<string, string, never>; pinned: Generated<boolean>;
    author_device_id: ColumnType<string, string, never>; author_person_id: ColumnType<string, string, never>;
    author_account_id: ColumnType<string, string, never>; author_label: ColumnType<string, string, never>;
    sensitive_confirmed: ColumnType<boolean, boolean | undefined, never>; client_id: ColumnType<string | null, string | null | undefined, never>;
    replaces_id: ColumnType<string | null, string | null | undefined, never>;
    created_at: ReadOnly<Date>; archived_at: ColumnType<Date | null, never, Date>; archived_by_account_id: ColumnType<string | null, never, string>;
    purge_after: ReadOnly<Date | null>;
  };
  // 공지 확인(포털 0023, 기기 단위). 넣기만 — notice_id·device_id 칸만(acked_at 은 늘 DB 기본값), device_id 는 core.device 외래키
  'messenger.notice_ack': { notice_id: ColumnType<string, string, never>; device_id: ColumnType<string, string, never>; acked_at: ReadOnly<Date> };
  // UPDATE 는 last_read_at 만(0021/0022)
  // M4 할 일(포털 0031). clinic_day 기본값 messenger.clinic_today()(서울 날짜), id 기본값 uuidv7()
  'messenger.round_item': {
    id: Generated<string>; clinic_day: Generated<string>; position: number; chair: string | null; text: string;
    done: Generated<boolean>; created_at: Generated<Date>; /** NULL = 대표원장 */ doctor_staff_id: string | null;
    /** 접수에서 배정한 줄(포털 요청 db/dev/m4-reception-portal-request.md — 아직 포털에 없음, 있을 때만 씀) */ reception_item_id: Generated<string | null>;
    /** 포털 0034: 진료 마무리(V)·귀가 시각. 마이그레이션 전에는 안 씀 */ done_at: Date | null; home_at: Date | null;
  };
  /** 접수 대기(포털 요청 중 — 표가 없으면 기능 숨김). 환자 이름은 오늘만, 로그·백업 데이터 없음 */
  'messenger.reception_item': {
    id: Generated<string>; clinic_day: Generated<string>; patient_name: string; note: Generated<string>; created_at: Generated<Date>;
    created_by_device_id: string | null; assigned_at: Date | null; assigned_by_device_id: string | null; assigned_round_item_id: string | null;
  };
  'messenger.todo_task': {
    id: Generated<string>; target: '전체' | '원장' | '기공사' | '데스크' | '진료실'; text: string; from_place: string;
    done: Generated<boolean>; done_at: Date | null; done_by: string | null; created_at: Generated<Date>;
    /** 보낸 기기(core.device, ON DELETE SET NULL) */ from_device_id: string | null;
  };
  /** 연관 문구(0031): prev2 없으면 NULL. messenger_app 은 SELECT·INSERT·DELETE 만 */
  'messenger.todo_phrase_day': { prev2: string | null; prev1: string; word: string; clinic_day: Generated<string> };
  'messenger.todo_word_day': { word: string; clinic_day: Generated<string> };
  'messenger.todo_word_hidden': { word: string };
  /** key: chairs·lab_device_ids·device_kinds·rounds.second_doctor_staff_id·rounds.chair_default_doctor (값 모양은 0031 todo_setting_valid) */
  'messenger.todo_setting': {
    key: 'chairs' | 'lab_device_ids' | 'device_kinds' | 'rounds.second_doctor_staff_id' | 'rounds.chair_default_doctor';
    value: unknown; updated_at: Generated<Date>;
  };
  'messenger.conversation_read': {
    conversation_id: ColumnType<string, string, never>; reader_kind: ColumnType<'place' | 'person', 'place' | 'person', never>;
    reader_id: ColumnType<string, string, never>; last_read_at: Date;
  };
}

export function createDb(config: Config): Kysely<Database> {
  const pool = new pg.Pool({
    ...config.db,
    max: 10,
    application_name: 'messenger',
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 30_000,
  });
  // 연결이 끊긴 유휴 연결의 오류가 프로세스를 죽이지 않게 한다(health가 'down'으로 알려 줌).
  pool.on('error', () => {});
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** DB가 응답하는지 확인한다. 시간 안에 답이 없으면 실패로 본다. */
export async function pingDb(db: Kysely<Database>, timeoutMs = 2000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('DB 응답 시간 초과')), timeoutMs);
  });
  try {
    await Promise.race([sql`select 1`.execute(db), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 대기실 TV 용 가린 대기 현황. 반드시 BEGIN; SET LOCAL ROLE r_display; SELECT … FROM messenger.v_queue_display; COMMIT;
 * messenger_app 은 r_display 의 멤버지만 INHERIT FALSE(포털 0018)라 SET ROLE 없이는 이 뷰를 읽을 수 없다.
 * SET LOCAL ROLE 동안에는 messenger_app 자기 권한이 빠져 뷰 하나만 읽히고, 트랜잭션이 끝나면 역할이 돌아온다
 * — 앱에 실수가 있어도 DB가 원래 이름·다른 표를 막는다(포털 ADR 006 §1·§8). 번호 모드도 뷰가 처리한다.
 */
export async function readDisplayQueue(db: Kysely<Database>): Promise<DisplayQueueItem[]> {
  return db.transaction().execute(async (trx) => {
    await sql`SET LOCAL ROLE r_display`.execute(trx);
    return trx
      .selectFrom('messenger.v_queue_display')
      .select(['masked_name', 'status', 'department', 'sort_order', 'reception_no'])
      .execute();
  });
}
