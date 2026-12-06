// 역할(DB 계정)과 데이터베이스 만들기 (ToDo 3.1). 설치할 때 관리자(superuser)로 한 번 실행한다.
//
// | 역할          | 접속 | 하는 일 |
// |---------------|------|---------|
// | migrator      | 예   | 구조 변경(마이그레이션). 표의 주인 |
// | app_login     | 예   | 앱 서버 접속. 자체 권한은 최소이고, 요청마다 r_owner/r_desk/r_staff/r_display 중 하나로 SET ROLE |
// | r_owner       | 아니오 | 원장 권한 |
// | r_desk        | 아니오 | 데스크 권한 |
// | r_staff       | 아니오 | 직원 본인 권한 |
// | r_display     | 아니오 | 대기실 TV(기기 용도 display): 로그인 없이 대기 순번 표시 뷰(환자 이름 가림)만 읽기 |
// | ops_writer    | 예   | 호스트 감시·백업 스크립트. ops 스키마에 쓰기만 |
// | backup_reader | 예   | pg_dump 전용 읽기(행 수준 보안을 건너뛰어야 전체를 백업할 수 있음) |
// | messenger_app | 예   | 원내 메신저 서비스(ToDo 4.13). 자기 스키마 messenger만. core 권한 없음(세션 확인은 포털 내부 API, 0018). 대기실 TV 경로만 SET ROLE r_display(물려받지 않음) |
//
// 비밀번호는 install.sh가 서버에서 무작위로 만들어 넘긴다. 저장소에는 절대 넣지 않는다.
import pg from 'pg';

export const LOGIN_ROLES = ['migrator', 'app_login', 'ops_writer', 'backup_reader', 'messenger_app'] as const;
export const GROUP_ROLES = ['r_owner', 'r_desk', 'r_staff', 'r_display'] as const;
export type LoginRole = (typeof LOGIN_ROLES)[number];

export interface BootstrapOptions {
  /** 관리자(superuser) 접속 주소 */
  adminUrl: string;
  /** 만들 데이터베이스 이름 */
  database: string;
  passwords: Record<LoginRole, string>;
}

const lit = (s: string) => pg.Client.prototype.escapeLiteral(s);
const ident = (s: string) => pg.Client.prototype.escapeIdentifier(s);

export async function bootstrap(opts: BootstrapOptions): Promise<void> {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(opts.database)) throw new Error(`데이터베이스 이름이 올바르지 않습니다: ${opts.database}`);
  const admin = new pg.Client({ connectionString: opts.adminUrl });
  await admin.connect();
  try {
    for (const role of LOGIN_ROLES) {
      const pw = opts.passwords[role];
      if (!pw || pw.length < 12) throw new Error(`${role} 비밀번호가 없거나 너무 짧습니다(12자 이상).`);
      await admin.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = ${lit(role)}) THEN CREATE ROLE ${ident(role)} LOGIN; END IF;
      END $$`);
      await admin.query(`ALTER ROLE ${ident(role)} LOGIN PASSWORD ${lit(pw)}`);
    }
    for (const role of GROUP_ROLES) {
      await admin.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = ${lit(role)}) THEN CREATE ROLE ${ident(role)} NOLOGIN; END IF;
      END $$`);
    }
    // app_login은 권한을 자동으로 물려받지 않는다(NOINHERIT). 요청마다 SET ROLE로 하나만 고른다.
    await admin.query('ALTER ROLE app_login NOINHERIT');
    for (const role of GROUP_ROLES) {
      await admin.query(`GRANT ${ident(role)} TO app_login WITH INHERIT FALSE, SET TRUE`);
    }
    // 메신저(ADR 006 §8, 0018): 대기실 TV 경로에서만 SET ROLE r_display로 v_queue_display를 읽는다.
    // 물려받지 않음(INHERIT FALSE) — 평소 messenger_app 권한에 r_display 것이 섞이지 않게. 역할 멤버십은 클러스터 단위라
    // migrator(NOCREATEROLE)가 마이그레이션에서 줄 수 없어 여기서 준다(0018은 확인만). 다시 실행하면 옵션을 같은 값으로 맞춘다.
    await admin.query('GRANT r_display TO messenger_app WITH INHERIT FALSE, SET TRUE');
    // 백업은 행 수준 보안(RLS)에 걸리지 않고 전체를 읽어야 한다. 쓰기는 못 한다.
    await admin.query('GRANT pg_read_all_data TO backup_reader');
    await admin.query('ALTER ROLE backup_reader BYPASSRLS');
    // 구조 변경 역할은 다른 역할을 만들거나 보안을 건너뛰지 못한다.
    await admin.query('ALTER ROLE migrator NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS');

    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [opts.database]);
    if (exists.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${ident(opts.database)} OWNER migrator ENCODING 'UTF8' TEMPLATE template0`);
    }
  } finally {
    await admin.end();
  }

  // 새 데이터베이스 안에서: 아무나 접속·생성하지 못하게
  const url = new URL(opts.adminUrl);
  url.pathname = `/${opts.database}`;
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    await db.query(`REVOKE ALL ON DATABASE ${ident(opts.database)} FROM PUBLIC`);
    await db.query(`GRANT CONNECT ON DATABASE ${ident(opts.database)} TO app_login, ops_writer, backup_reader, messenger_app`);
    await db.query(`ALTER DATABASE ${ident(opts.database)} SET timezone TO 'Asia/Seoul'`);
    await db.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
  } finally {
    await db.end();
  }
}

/**
 * 개발·테스트 전용 고정 비밀번호(`pnpm db:up`으로 켠 127.0.0.1 개발 DB에서만 씀).
 * DB 역할은 PostgreSQL 전체에 하나씩이라 테스트와 미리보기가 같은 값을 써야 서로 덮어쓰지 않는다.
 * 운영 서버 비밀번호는 install.sh가 무작위로 만든다.
 */
export const DEV_ONLY_PASSWORDS: Record<LoginRole, string> = {
  migrator: 'dev-only-migrator',
  app_login: 'dev-only-app-login',
  ops_writer: 'dev-only-ops-writer',
  backup_reader: 'dev-only-backup-reader',
  messenger_app: 'dev-only-messenger-app',
};
