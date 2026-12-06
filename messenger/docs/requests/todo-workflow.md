# 포털에 부탁 — 연결 할 일 표 (0044)

메신저 사본: `docs/portal-schema/0044_todo_workflow.sql`.

0036 은 포털 `0036_leave_proxy_flag` 와 번호가 겹칩니다. 포털 최신이 `0043_nav_lab_on.sql` 이므로 0044 로 넣습니다. 멱등(IF NOT EXISTS)이라 그대로 적용할 수 있습니다.

- 업무 하나 = `todo_task` 한 줄. `run_id`, `chain_step`(지금 단계)
- `todo_chain_event`: 단계별 완료 이력(누가·언제·메모). 요청은 position 0
- 체크하면 같은 줄의 담당(`target`)과 `chain_step` 만 바뀝니다. 다음 사람용 할 일을 새로 만들지 않습니다
- 템플릿 3개: 재료 주문(원장 주문하기 → 요청자 수령확인하기), 기공 의뢰, 수리 요청
- 표나 `chain_step` 칸이 없으면 메신저는 단계 기능만 숨기고 켜진 채로 둡니다
- 환자 이름은 넣지 않습니다. 마감·지연·승인/반려는 없습니다
