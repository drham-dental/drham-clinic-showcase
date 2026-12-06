#!/usr/bin/env bash
# 대기실 대기 순번·원장 동선 하루 지우기 (2026-10-24 메신저 합의, 0031). systemd 타이머 dental-queue-purge.timer(매일 23:59·00:05 서울).
# 원장 동선(messenger.round_item)은 서울 날짜가 지난 줄만 지운다(원장 2026-10-31).
# 꺼져 있던 시각은 다시 돌리지 않는다(아침에 돌면 그날 순번을 지우므로 — 지난 기록은 메신저 앱이 시작할 때 지움).
#
#   sudo ops/queue-purge.sh
#
# messenger.queue_entry를 **전부** 지운다. 몇 번 돌려도 결과가 같다(이미 비었으면 0건).
# 대기 순번은 NAS 백업·외부 전달·다른 곳으로 보내지 않는다(백업은 구조만, structure_only).
# 메신저 앱도 시작할 때 오늘 이전 기록을 지운다(메신저 쪽 몫).
# 최소 권한: messenger_app 역할(대기 순번 지우기 권한만 씀).
#
# 환경: COMPOSE_FILE, DB_NAME, 시험용 DB_TEST_HOST(lib/db.sh)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR source=lib/common.sh
. "$HERE/lib/common.sh"
# shellcheck source-path=SCRIPTDIR source=lib/db.sh
. "$HERE/lib/db.sh"

db_psql messenger_app "$DB_NAME" >/dev/null <"$HERE/queue-purge.sql"
echo "대기 순번·지난 원장 동선 지움($(date '+%Y-%m-%d %H:%M'))"
