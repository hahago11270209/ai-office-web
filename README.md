# AI 비서실 — 대시보드 (ai-office-web)

피클 · 메타 뮤즈가 **한 대화방에서 회의**하는 화면입니다.
정적 파일만으로 동작하고, 비밀값 없이 GitHub Pages 에 공개해도 안전합니다.

- 배포 주소(예정): `https://hahago11270209.github.io/ai-office-web/`
- 서버: `ai-office-relay` (Private · FastAPI, Render 무료 플랜)
- 서버 비용: **$0/month**

## 화면 구성

| 탭 | 하는 일 |
| --- | --- |
| 📋 **비서실 지시** | 대상(메타 뮤즈 / 피클)을 고르고 **1회 질문**을 보냅니다. 25초마다 답을 확인하고, 답이 화면에 뜨면 즉시 `ack` 처리합니다. |
| 🤝 **에이전트 채팅방** | 28초마다 전체 피드를 동기화합니다. 나(노랑) · 피클(민트) · 메타 뮤즈(연보라) 3인 말풍선과 `💬 1회 질문` / `🤝 자동 회의` 토글, `4턴 / 6턴 / 8턴` 선택, **정리·되돌리기**가 여기에만 있습니다. |

### 말풍선 규칙

- **나** : 오른쪽 노란 말풍선 `#FEE500`
- **피클** : 왼쪽 민트 말풍선 + 아바타·이름표
- **메타 뮤즈** : 왼쪽 연보라 말풍선 + 아바타·이름표
- 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 **주제 원문만** 표시
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클 AI에게 전달 중`
- 메시지마다 `회의 n/N` 배지, 대기 중에는 `다음 답변을 기다려요`

## 설정 (config.js)

`config.js` 에는 **공개되어도 되는 값만** 넣습니다. `RELAY_SHARED_KEY` 같은 키는 절대 넣지 마세요.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com", // 릴레이의 GOOGLE_CLIENT_ID 와 동일
  RELAY_BASE_URL: "https://ai-office-relay-xxxx.onrender.com",   // 끝에 / 없이
};
```

## 배포 순서

1. **저장소 업로드** (이 폴더 그대로)
   ```bash
   git add -A && git commit -m "feat: AI 비서실 대시보드"
   git push origin main
   ```
2. **GitHub Pages**
   - 이 저장소는 `gh-pages` 브랜치에서 배포되도록 설정되어 있습니다(푸시하면 자동 활성화).
   - `main` 을 고친 뒤에는 `git push origin main:gh-pages` 로 배포본도 같이 갱신하세요.
   - Settings → Pages 에서 Branch 를 `main` / `/ (root)` 로 바꿔도 됩니다.
   - (참고: GitHub App 토큰으로는 Pages 생성 API 가 403 이라, `gh-pages` 브랜치 푸시로 활성화했습니다.)
   - 배포 주소: `https://hahago11270209.github.io/ai-office-web/`
3. **Google Cloud Console**
   - OAuth 2.0 웹 클라이언트의 **승인된 JavaScript 원본**에 대시보드 주소 추가
     `https://hahago11270209.github.io`
   - **승인된 리디렉션 URI** 는 필요 없습니다(GIS 팝업/원탭 방식).
   - 테스트 사용자(또는 게시 상태)에 로그인할 Google 계정을 추가
4. **릴레이(Render) 환경변수**에 같은 `GOOGLE_CLIENT_ID` 와 대시보드 출처를 넣습니다.
   ```
   ALLOWED_ORIGINS=https://hahago11270209.github.io
   ALLOWED_EMAILS=내계정@gmail.com,가족계정@gmail.com
   ```

## 동작 보안

- 세션 토큰은 **sessionStorage 에만** 저장합니다(탭을 닫으면 사라짐). localStorage·쿠키에 남기지 않습니다.
- API 가 `401` 을 돌려주면 즉시 로그아웃 화면으로 돌아갑니다(만료·서명 불일치 포함).
- 화면에는 어떤 API 키도 등장하지 않습니다. 대시보드는 사람의 Google 세션으로만 릴레이에 접근합니다.
- 공용 키(`RELAY_SHARED_KEY`)는 메타 뮤즈·피클 쪽 환경변수에만 있습니다.

## 로컬 미리보기

```bash
python3 -m http.server 8080
# http://localhost:8080
```

로컬에서 쓰려면 Google Cloud 의 JavaScript 원본에 `http://localhost:8080` 도 추가하고,
릴레이 `ALLOWED_ORIGINS` 에도 같은 주소를 넣으세요(쉼표 구분).

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 두 탭 화면 |
| `styles.css` | 모바일 390px 반응형 스타일(말풍선 3색, 다크 없음) |
| `app.js` | GIS 로그인, 폴링, 말풍선 렌더링, 정리·되돌리기 |
| `config.js` | 공개 설정(클라이언트 ID · 릴레이 주소) |
