# 2·3·4차 메뉴 (subnav)

포털이 `/portal/subnav.js` 와 `/portal/subnav.css` 를 준다. 로그인 여부와 상관없이 `nav.js` 와 같은 방식으로 받는다. 주소 뒤 `?v=2` 는 캐시 구분이다. 스크립트·스타일을 바꾸면 이 숫자를 `apps/api/src/nav/subnav.ts` 의 `SUBNAV_RELEASE` 와 `apps/web/index.html` 에서 같이 올린다.

호스트 페이지는 빈 칸과 설정만 둔다. 스크립트가 `.subnav-l2`, `.subwell`(3차·구분·4차·알림)을 그린다. 2차가 없으면 우물만 그린다. 우물에 넣을 것이 없으면 우물 자체를 만들지 않는다. 숫자는 탭의 `.tab-badge` 로만 보인다. 활성 항목은 `is-on` 이다.

```html
<div id="dental-subnav"></div>
<script type="application/json" id="dental-subnav-config">
{
  "l2": [
    { "id": "todo", "label": "할 일", "href": "/messenger/todo", "active": true, "badge": { "count": 1, "mute": true } },
    { "id": "talk", "label": "대화", "href": "/messenger/", "badge": { "count": 3 } },
    { "label": "공지", "href": "/messenger/notice" }
  ]
}
</script>
<script src="https://포털출처/portal/subnav.js?v=2"></script>
```

설정 스크립트 없이 직접 그릴 수도 있다. `href` 가 있으면 `a`, 없으면 `button` 이다.

```html
<div id="dental-subnav"></div>
<script src="https://포털출처/portal/subnav.js?v=2"></script>
<script>
  DentalSubnav.render(document.getElementById('dental-subnav'), {
    l2: [
      { label: '연차 달력', href: '/calendar', active: true, badge: { count: 4 } },
      { label: '출퇴근', href: '/owner/attendance-review' }
    ],
    actions: [{ label: '연차 신청', href: '/me/request', primary: true }],
    l3: [
      { label: '재직자', href: '/owner/staff', active: true, badge: { count: 8, mute: true } },
      { label: '퇴사자', href: '/owner/staff?view=retired' }
    ],
    l4: [{ label: '원내 기공 보고서', href: '/reports/lab', active: true }],
    alerts: {
      chips: [{ text: '미정산', count: 2, suffix: '건', attention: true }],
      actions: [{ label: '미완성 가이드', href: '/reports/surgery', count: 12 }]
    }
  });
  DentalSubnav.clear(document.getElementById('dental-subnav'));
</script>
```

수술일정처럼 2차가 없으면 `l2` 를 빼면 된다. 우물만 나온다.

```js
DentalSubnav.render(document.getElementById('dental-subnav'), {
  alerts: {
    chips: [{ text: '09:30 예약', count: 2, suffix: '건 숨김', dot: true }],
    actions: [{ label: '미완성 가이드', count: 12 }]
  }
});
```

스타일은 `#dental-subnav` 안에만 적용된다. 호스트의 `a`·`button` 규칙이 메뉴를 덮지 않고, 메뉴 규칙도 페이지의 같은 클래스 이름으로 새지 않는다. `all:revert` 는 `svg` 자손을 빼서 path 의 `d` 가 지워지지 않는다.

## 1차 메뉴의 기공

기공(`lab`)은 원장·데스크·기공 CAD·진료실·체어의 1차 메뉴에 있다. 누르면 기공장부 `/reports/lab-ledger` 만 연다. 금액 칸은 없다. 현재 항목 밑줄은 접두가 가장 긴 쪽이라, `/reports/lab-ledger` 는 경영의 `/reports` 를 켜지 않는다.

기공 건수·비용(`/reports/lab-stats`)과 경영(`/reports/`)은 원장만이다. 체어에는 `reports_role` 을 주지 않는다. 로그인 없는 자리 기기(공용 상태)도 세션 메뉴로 기공을 본다. 수술일정은 좌석 역할이 있을 때만 보이고, 체어의 기공장부 단언으로는 열리지 않는다. 대기실 TV와 출퇴근 태블릿은 기공을 열지 않는다.
