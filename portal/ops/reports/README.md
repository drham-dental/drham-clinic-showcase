# 기존 덴트웹 보고서를 포털 주소로 잇기

보고서 화면·로그인·쿠키·정적 파일은 이미 호스트의 `dentweb-lab-dashboard.service`(`/opt/dentweb/lab-dashboard`, `127.0.0.1:5088`)가 제공합니다. 이 저장소는 그 서비스를 바꾸거나 같은 포트에 두 번째 서버를 띄우지 않습니다. 이미지를 새로 만들지 않습니다. 비밀번호와 토큰도 만들지 않습니다.

Caddy는 Docker 안이라 컨테이너의 `127.0.0.1`은 호스트의 5088이 아닙니다. 기본 설치(`REPORTS` 없음)는 `/reports`를 404로 두고 포털 `/login`·`/health`만 엽니다.

## 켜기

꾸러미에 들어 있는 스크립트만 씁니다. 서버의 compose 원본을 손으로 고치지 않습니다.

```
sudo /opt/dental/ops/reports/reports-bridge.sh enable
```

이 명령이 하는 일:

1. `/etc/dental/reports-bridge.on` 표시(판 폴더 밖, 비밀 아님)
2. `dental-reports-bridge.service`와 소켓 권한 drop-in. 대상은 `127.0.0.1:5088`만. 지금 떠 있는 Caddy 사용자(uid)만 소켓에 연결되게 맞춥니다. `caddy:2.11.7-alpine`은 `USER`가 없어 root입니다.
3. 지금 판의 `.env`에 `REPORTS=on` 한 줄만 더함(다른 줄은 유지)
4. `ops/compose.reports-bridge.yml`을 더해 Caddy에 `/run/dental`만 마운트하고 Caddy만 다시 만듦

포털에 들어온 원장(비밀번호와 이미 등록된 OTP로 연 세션)은 `/reports`가 바로 열리게 포털이 짧은 단언을 붙입니다. 원장이 아니면 정해진 주소만 열립니다: 지정 좌석은 수술일정·기공장부, 직원·데스크 로그인과 **로그인하지 않은 원장실·데스크·체어 PC**는 기공장부와 오늘 예약(`GET /reports/api/today-appointments`)만. 경영·건수·내보내기는 원장만입니다. 출퇴근 태블릿·대기실 TV·업무망 밖·등록 안 된 기기는 보고서 내용에 닿지 않습니다(표는 `ASSERTION.md` '포털이 이미 하는 일' 3). 단언의 필드·검사·열쇠는 `ASSERTION.md`입니다. 덴트웹이 그 단언을 검사하기 전에는 기존 로그인(비밀번호가 없으면 503)이 그대로입니다. 그 로그인을 끄지 않습니다. 이 저장소는 `set_owner_password.sh`를 부르거나 비밀번호를 만들지 않습니다.

다음 서명 꾸러미를 설치하거나 되돌려도 표시 파일이 남아 있으면 `REPORTS=on`이 다시 써지고, 표시가 없으면 `.env`에 `REPORTS`를 넣지 않습니다. 브리지 유닛은 `install.sh`가 덮어쓰지 않습니다.

## 끄기

```
sudo /opt/dental/ops/reports/reports-bridge.sh disable
```

표시와 `REPORTS` 줄을 지우고 Caddy를 기본 구성으로 다시 만듭니다. `/reports`는 404, `/login`과 `/health`는 포털입니다. `dentweb-lab-dashboard.service`는 끄지 않습니다.

브리지만 죽었을 때 포털은 그대로이고, `/reports`는 502(브리지가 떠 있고 5088이 없을 때) 또는 연결 실패입니다.

`/messenger/api/internal/dentweb/reports`는 바깥 Caddy에서 계속 404입니다. 메신저 서비스는 `127.0.0.1:13000:3000`만 엽니다(0.0.0.0·업무망 아님). 수신 토큰은 비어 있습니다.
