-- 하루 지우기(dental-queue-purge.timer, 매일 23:59와 00:05 서울). 몇 번 돌려도 결과가 같다. messenger_app 권한.
-- 메신저 앱도 시작할 때 오늘 전 기록을 같은 방식으로 지운다(메신저 쪽).
-- 대기 순번: 전부 지움.
DELETE FROM messenger.queue_entry;
-- 원장 동선(0031): 서울 날짜가 지난 줄만(원장 2026-10-31 20:22). 23:59 회차는 0건, 00:05 회차가 어제 것을 지움.
DELETE FROM messenger.round_item WHERE clinic_day < messenger.clinic_today();
-- 접수 대기(0031): 환자 이름은 오늘만. 동선 줄과 서로 ON DELETE SET NULL이라 순서 상관없음.
DELETE FROM messenger.reception_item WHERE clinic_day < messenger.clinic_today();
-- 할 일(0031): 끝난 할 일은 done_at 7일 뒤(원장 2026-10-31 20:31).
DELETE FROM messenger.todo_task WHERE done AND done_at < now() - interval '7 days';
-- 자주 쓰는 말(0031): 최근 14일(오늘 포함)만 남김.
DELETE FROM messenger.todo_word_day WHERE clinic_day <= messenger.clinic_today() - 14;
DELETE FROM messenger.todo_phrase_day WHERE clinic_day <= messenger.clinic_today() - 14;
