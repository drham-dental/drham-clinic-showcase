// 명령줄 도구.
//   node src/cli.ts bootstrap   — 역할·데이터베이스 만들기(관리자 접속 필요, 설치 시 1회)
//   node src/cli.ts migrate     — 마이그레이션 적용(migrator 접속)
//   node src/cli.ts status      — 현재 DB 버전과 적용 목록
//   node src/cli.ts first-admin — 첫 설치 원장 계정 admin/12345(원장 계정이 이미 있으면 아무것도 안 함, install.sh 5단계)
// 접속 주소는 환경 변수로 받는다: DATABASE_ADMIN_URL(관리자), DATABASE_MIGRATOR_URL(migrator).
// 비밀번호는 환경 변수 DB_PW_MIGRATOR, DB_PW_APP_LOGIN, DB_PW_OPS_WRITER, DB_PW_BACKUP_READER, DB_PW_MESSENGER_APP (install.sh가 넣어 줌).
import pg from 'pg';
import { bootstrap } from './bootstrap.ts';
import { ensureFirstAdmin } from './first-admin.ts';
import { appliedMigrations, migrate, MigrationError } from './migrate.ts';

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`[중단] 환경 변수 ${name}이(가) 필요합니다.`);
    process.exit(1);
  }
  return v;
}

const command = process.argv[2];
try {
  if (command === 'bootstrap') {
    await bootstrap({
      adminUrl: need('DATABASE_ADMIN_URL'),
      database: process.env.DATABASE_NAME ?? 'dental',
      passwords: {
        migrator: need('DB_PW_MIGRATOR'),
        app_login: need('DB_PW_APP_LOGIN'),
        ops_writer: need('DB_PW_OPS_WRITER'),
        backup_reader: need('DB_PW_BACKUP_READER'),
        messenger_app: need('DB_PW_MESSENGER_APP'),
      },
    });
    console.log('[완료] 역할과 데이터베이스를 준비했습니다.');
  } else if (command === 'first-admin') {
    const client = new pg.Client({ connectionString: need('DATABASE_MIGRATOR_URL') });
    await client.connect();
    try {
      const r = await ensureFirstAdmin(client);
      console.log(r === 'created' ? '[완료] 첫 원장 계정(admin)을 만들었습니다. 첫 로그인 때 비밀번호·OTP를 바꿔야 합니다.' : '[완료] 원장 계정이 이미 있어 그대로 둡니다.');
    } finally {
      await client.end();
    }
  } else if (command === 'migrate' || command === 'status') {
    const client = new pg.Client({ connectionString: need('DATABASE_MIGRATOR_URL') });
    await client.connect();
    try {
      if (command === 'migrate') {
        const r = await migrate(client);
        console.log(
          r.applied.length === 0
            ? `[완료] 새로 적용할 것이 없습니다. DB 버전 ${r.after}`
            : `[완료] ${r.applied.length}개 적용: ${r.applied.join(', ')} — DB 버전 ${r.before} → ${r.after}`,
        );
      } else {
        const list = await appliedMigrations(client);
        console.log(`DB 버전 ${list.at(-1)?.version ?? 0}`);
        for (const m of list) console.log(`  ${String(m.version).padStart(4, '0')} ${m.name}  (${m.applied_at.toISOString()})`);
      }
    } finally {
      await client.end();
    }
  } else {
    console.error('사용법: node src/cli.ts bootstrap | migrate | status | first-admin');
    process.exit(1);
  }
} catch (error) {
  if (error instanceof MigrationError) {
    console.error(`[실패] ${error.message}`);
    process.exit(1);
  }
  throw error;
}
