# 요청: 알림 설정(PC별 소리·알림 창)을 포털에 저장

상태: **선택** — 메신저 0.2.9 는 포털 없이 `localStorage` 로 이 PC 설정을 저장함.
원장님 2026-11-06: 진료실 PC 는 소리 없이 눈에 띄게.

## 필요한 것(포털)
- `messenger` 설정 키 또는 표: 기기(`core.device.id`) → `{ flash, system, title, favicon, sound }`
- 또는 PC 종류 기본값만 `todo_setting` 허용 키에 추가
- `messenger_app` SELECT·UPDATE

메신저가 키를 읽으면 localStorage 대신 서버 값을 씀.
