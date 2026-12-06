// 서버 시작점: 설정 읽기 → (틀리면 시작 거부) → DB 준비 → 듣기 시작.
import { buildApp } from './app.js';
import { PortalIntrospectVerifier } from './auth/session-verifier.js';
import { ConfigError, loadEnvFile, parseConfig, type Config } from './config.js';
import { ChatHub } from './chat/hub.js';
import { ChatStore } from './chat/store.js';
import { NoticeStore } from './notice/store.js';
import { PgTodoStore } from './todo/pg-store.js';
import { type ReceptionRepo, type TodoRepo, TodoStore } from './todo/store.js';
import { isOwnerDelivery } from './dentweb/access.js';
import { PgDentwebStore } from './dentweb/store.js';
import { createDb, pingDb, readDisplayQueue } from './db.js';

let config: Config;
try {
  loadEnvFile();
  config = parseConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const db = createDb(config);
const todo: TodoRepo & ReceptionRepo = config.todoStore === 'db' ? new PgTodoStore(db) : new TodoStore();
const hub = new ChatHub();
const app = await buildApp({
  config,
  checkDb: () => pingDb(db),
  verifier: new PortalIntrospectVerifier({ url: config.session.introspectUrl, bearerToken: config.session.introspectToken }),
  readDisplayQueue: () => readDisplayQueue(db),
  chat: { store: new ChatStore(db), hub, notices: new NoticeStore(db) },
  dentweb: {
    store: new PgDentwebStore(db),
    token: config.dentwebIngressToken,
    notify: (event) => hub.sendWhere((s) => isOwnerDelivery(s.viewer), event),
  },
  todo,
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, '서버를 멈춥니다');
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info({ env: config.env }, '메신저 서버 준비됨');
} catch (err) {
  app.log.fatal({ err }, '서버를 시작하지 못했습니다');
  await db.destroy();
  process.exit(1);
}
