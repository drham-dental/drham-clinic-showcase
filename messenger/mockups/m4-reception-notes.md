# M4 · 접수 → 체어 동선 워크플로우 메모

목업: m4-reception-desk / room / reorder / flow .png (소스 m4-reception.html#desk 등)

## 흐름과 탭 수
1. **데스크**: [이름] Tab [내용] Enter → `접수 대기`에 올라감. 입력칸 2개 + Enter 1회. 내용은 단어 칩으로 넣을 수 있음.
2. **진료실(체어·원장 PC에서도 가능)**: 대기 카드에서 체어 번호(1~7·수술실) **1탭** → 원장 동선 맨 아래에 `3번 · 홍길동 · 2차프렙 스캔`으로 등록되고 카드는 대기 목록에서 사라짐. 5초 되돌리기 토스트. 2인 진료일에는 그 체어의 기본 의사 열로 들어감(열 이동은 기존 `→ 김원장` 버튼).
3. **순서 조절**: ⠿를 끌어 놓기, 또는 ↑/↓ 1탭에 한 칸(큰 버튼). 모든 PC에 바로 반영.
- 합계: 접수 1회 입력, 배정 1탭, 순서 조절은 한 칸당 1탭.

## 데이터 모델 (포털 봇 전달)
```sql
CREATE TABLE messenger.reception_item (
  id                     BIGSERIAL PRIMARY KEY,
  clinic_day             DATE NOT NULL,           -- 진료일(KST)
  patient_name           TEXT NOT NULL,           -- 오늘만 보관
  note                   TEXT NOT NULL DEFAULT '',
  created_by_device_id   TEXT NOT NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  assigned_round_item_id BIGINT NULL REFERENCES round_item(id) ON DELETE SET NULL,
  assigned_at            TIMESTAMPTZ NULL,
  assigned_by_device_id  TEXT NULL
);
CREATE INDEX reception_item_day_idx ON messenger.reception_item (clinic_day, assigned_round_item_id);
```
- round_item에는 `reception_item_id BIGINT NULL`을 추가해 이름을 표시할 때 조인하는 방식을 권장함(이름을 round_item에 복사하지 않음). 복사가 더 간단하면 round_item.label에 넣되, 같은 자정 삭제 대상으로 둠.
- 2인 진료 설정(이전 메모)에 `chair_default_doctor`(체어 번호 → staff_id)를 추가.
- API:
  - `POST /reception {patientName, note}`
  - `GET /reception?day=&status=waiting`
  - `POST /reception/:id/assign {chair}`: 서버가 한 트랜잭션에서 round_item을 만들고 assigned_*를 채움. 이미 배정됐으면 409 → 동시 탭 중복 방지
  - `DELETE /reception/:id/assign`: 되돌리기
  - `PATCH /rounds/order {ids:[...]}`
  - 실시간 이벤트로 모든 PC 갱신

## 개인정보
- 자정 정리 작업에서 `DELETE FROM messenger.reception_item WHERE clinic_day < 오늘` (round_item과 같은 시점). 백업·로그·덤프 대상에서 제외하고, 서버 로그에 이름을 남기지 않음.
- 이름은 단어 칩 학습에서 제외함(`note`만 학습). 화면에 `🔒 오늘만 보관` 힌트를 표시.
- 실명 전체는 기본적으로 데스크·진료실 PC에서만 보임.

## 열린 질문
1. 체어 PC·원장 PC에서는 `김○○`(성 + ○○)으로만 보여줄지? (제안: 체어 PC는 마스킹, 원장 PC는 원장님이 결정)
2. 동명이인 구분: 접수 시간 외에 생년 끝자리 같은 표시가 필요한지?
3. 배정 위치: 맨 아래(목업) vs 같은 체어의 기존 항목 바로 뒤?
4. 배정하지 않은 대기 카드는 자정까지 남겨둘지, 데스크에서 직접 지우게 할지?
5. 체어 PC에서도 배정 버튼을 보여줄지, 진료실·원장 PC만 보여줄지?
6. 이름 없이 내용만 접수하는 경우(예: 구급 환자)를 허용할지?
