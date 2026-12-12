/* ─────────────────────────────────────────────────────────────
   AI 비서실 대시보드 설정 (공개 저장소 · GitHub Pages)
   ※ 여기에는 절대 비밀값을 넣지 마세요. 이 파일은 누구나 볼 수 있습니다.
     - GOOGLE_CLIENT_ID : 공개되어도 되는 OAuth 웹 클라이언트 ID
     - RELAY_BASE_URL   : Render 에 올린 릴레이 서버 주소
     - RELAY_SHARED_KEY · SESSION_SECRET 같은 키는 절대 넣지 않습니다.
   ───────────────────────────────────────────────────────────── */

window.AI_OFFICE_CONFIG = {
  // ① Google Cloud Console > 사용자 인증 정보 > OAuth 2.0 웹 클라이언트 ID
  //    (릴레이 서버의 GOOGLE_CLIENT_ID 환경변수와 같은 값)
  GOOGLE_CLIENT_ID: "636652724564-qbsc4p0h5tsbjajopungemg20bqjfhkm.apps.googleusercontent.com",

  // ② Render 릴레이 주소 (끝에 / 없이)
  RELAY_BASE_URL: "https://ai-office-relay-rtu5.onrender.com",

  // ③ 폴링 주기 (ms) ─ 기본값 그대로 두면 됩니다.
  OFFICE_POLL_MS: 25000, // 비서실 지시 : 답변 확인 주기
  ROOM_SYNC_MS: 28000, // 에이전트 채팅방 : 피드 동기화 주기
};
