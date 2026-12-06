# 요청(초안): 체어 '진료 중 · 정리 금지' 표시를 서버 재시작 뒤에도 남기기

상태: **요청 전 초안 — 지금은 필요 없음**. 메신저 서버는 DDL 을 돌리지 않으므로, 필요해지면 포털(portal)에 이 표를 요청한다.

## 지금(v0.3, 포털 변경 없음)
- 메신저 서버 메모리(`apps/server/src/hold/store.ts`)에 `체어 이름 → 켠 시각 + (있으면) 켤 때의 환자 이름·접수 메모` 를 둔다(원장님 2026-11-02 18:30). 자정에 지움.
- 새로고침·다른 PC 는 서버 상태를 읽으므로 그대로 보인다(실시간 `hold.changed` + 5초마다 다시 읽기).
- 매일 자정(Asia/Seoul) 지나면 모두 지운다.
- **서버를 다시 켜면 표시가 모두 꺼진다.** 원내 미니PC 재시작은 진료 시간 밖이 보통이고, 표시는 하루 안의 짧은 상태라 받아들일 수 있다고 봤다. 진료 중 재시작 뒤에는 체어 PC 에서 버튼을 다시 누르면 된다.

## 필요해지면 요청할 표(예시)
```sql
CREATE TABLE messenger.chair_hold (
  chair       text PRIMARY KEY,            -- todo_setting 'chairs' 의 이름
  since       timestamptz NOT NULL DEFAULT now(),
  device_id   uuid NULL,                   -- 켠 기기(감사용)
  clinic_day  date NOT NULL                -- Asia/Seoul 날짜, 자정 지우기용
);
GRANT SELECT, INSERT, DELETE ON messenger.chair_hold TO messenger_app;
```
- 환자 정보 칸은 두지 않는다. 보관 기한 없음(자정에 지움).
