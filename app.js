/* ─────────────────────────────────────────────────────────────
   AI 비서실 대시보드 (공개 · GitHub Pages)

   · Google 로그인 게이트 (GIS `accounts.id`) → 세션 토큰은 sessionStorage 에만 보관
   · 탭 1 비서실 지시 : 대상(뮤즈/피클) 선택 → 1회 질문 → 25초 폴링 → 화면에 뜨면 즉시 ack
   · 탭 2 에이전트 채팅방 : 28초마다 피드 동기화, 3인 말풍선, 정리·되돌리기
   · 어떤 비밀값도 이 파일에 두지 않습니다(config.js 의 공개 값만 사용).
   ───────────────────────────────────────────────────────────── */

(function () {
  "use strict";

  var cfg = window.AI_OFFICE_CONFIG || {};
  var RELAY_BASE_URL = String(cfg.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
  var GOOGLE_CLIENT_ID = String(cfg.GOOGLE_CLIENT_ID || "").trim();
  var OFFICE_POLL_MS = Number(cfg.OFFICE_POLL_MS) > 0 ? Number(cfg.OFFICE_POLL_MS) : 25000;
  var ROOM_SYNC_MS = Number(cfg.ROOM_SYNC_MS) > 0 ? Number(cfg.ROOM_SYNC_MS) : 28000;

  var STORAGE = {
    session: "ai_office_session",
    mode: "ai_office_room_mode",
    turns: "ai_office_meeting_turns",
    target: "ai_office_office_target",
  };

  var AGENTS = {
    pickle: { name: "피클", initial: "피", label: "피클 AI" },
    muse: { name: "메타 뮤즈", initial: "뮤", label: "메타 뮤즈" },
  };

  var state = {
    session: null,
    tab: "office",
    target: "agent-room",
    mode: "single",
    turns: 4,
    office: { messages: [], awaiting: {}, timer: null },
    room: { items: [], signature: "", syncing: false, compact: false, timer: null },
    acked: {},
  };

  /* ── 작은 도구들 ─────────────────────────────────────────── */

  function $(id) {
    return document.getElementById(id);
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function storageGet(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch (err) {
      /* 사파리 프라이빗 모드 등: 저장 실패는 무시 */
    }
  }

  function storageRemove(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (err) {
      /* noop */
    }
  }

  var toastTimer = null;
  function toast(message) {
    var node = $("toast");
    node.textContent = message;
    node.hidden = false;
    window.requestAnimationFrame(function () {
      node.classList.add("is-visible");
    });
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      node.classList.remove("is-visible");
      toastTimer = window.setTimeout(function () {
        node.hidden = true;
      }, 200);
    }, 2400);
  }

  function formatTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    } catch (err) {
      return "";
    }
  }

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px";
  }

  /* ── 세션 ────────────────────────────────────────────────── */

  function loadSession() {
    var raw = storageGet(STORAGE.session);
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expiresAt && Date.now() > Number(parsed.expiresAt)) {
        storageRemove(STORAGE.session);
        return null;
      }
      return parsed;
    } catch (err) {
      storageRemove(STORAGE.session);
      return null;
    }
  }

  function saveSession(session) {
    storageSet(STORAGE.session, JSON.stringify(session));
  }

  /* ── API ─────────────────────────────────────────────────── */

  function ApiError(status, message, payload) {
    this.name = "ApiError";
    this.status = status;
    this.message = message;
    this.payload = payload || null;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  function messageFor(status, detail, payload) {
    if (payload && payload.message) return payload.message;
    if (status === 401) return "로그인이 필요해요. 다시 로그인해 주세요.";
    if (status === 403) return "이 요청은 허용되지 않았어요.";
    if (status === 404) return "해당 메시지를 찾지 못했어요.";
    if (status === 409) return "이미 처리된 요청이에요.";
    if (status === 422) return "입력값을 확인해 주세요.";
    if (status === 429) return "요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요.";
    if (status >= 500) return "릴레이 서버에 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.";
    return detail ? String(detail) : "요청을 처리하지 못했어요.";
  }

  function api(path, options) {
    var opts = options || {};
    var method = opts.method || "GET";
    var body = opts.body;
    var auth = opts.auth !== false;

    if (!RELAY_BASE_URL || RELAY_BASE_URL.toUpperCase().indexOf("YOUR-RELAY") >= 0) {
      return Promise.reject(
        new ApiError(0, "config.js 의 RELAY_BASE_URL 을 먼저 설정해 주세요.")
      );
    }

    var headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }

    return fetch(RELAY_BASE_URL + path, {
      method: method,
      headers: headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    })
      .catch(function () {
        throw new ApiError(
          0,
          "서버에 연결하지 못했어요. 무료 플랜은 잠들어 있으면 첫 요청이 30초쯤 걸릴 수 있어요."
        );
      })
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (response.status === 401) {
              signOut("세션이 만료됐어요. 다시 로그인해 주세요.");
              throw new ApiError(401, "세션이 만료됐어요.");
            }
            if (!response.ok) {
              var detail = data && (data.detail || data.message);
              throw new ApiError(response.status, messageFor(response.status, detail, data), data);
            }
            return data || {};
          });
      });
  }

  function sendAck(itemId) {
    if (!itemId || state.acked[itemId]) return;
    state.acked[itemId] = true;
    api("/api/muse-chat/ack", { method: "POST", body: { id: itemId } }).catch(function (err) {
      delete state.acked[itemId];
      if (err.status !== 401) {
        /* ack 실패는 화면 동작을 막지 않는다 */
      }
    });
  }

  /* ── 로그인 ──────────────────────────────────────────────── */

  function configIssue() {
    if (!RELAY_BASE_URL || RELAY_BASE_URL.toUpperCase().indexOf("YOUR-RELAY") >= 0) {
      return "config.js 의 RELAY_BASE_URL 을 Render 릴레이 주소로 바꿔 주세요.";
    }
    if (
      !GOOGLE_CLIENT_ID ||
      GOOGLE_CLIENT_ID.toUpperCase().indexOf("YOUR_GOOGLE_CLIENT_ID") >= 0 ||
      GOOGLE_CLIENT_ID.indexOf(".apps.googleusercontent.com") < 0
    ) {
      return "config.js 의 GOOGLE_CLIENT_ID 를 Google OAuth 웹 클라이언트 ID 로 바꿔 주세요.";
    }
    return "";
  }

  function initGoogleSignIn() {
    var hint = $("login-hint");
    var issue = configIssue();
    if (issue) {
      hint.textContent = issue;
      return;
    }

    var attempts = 0;
    function tryRender() {
      var gsi = window.google && window.google.accounts && window.google.accounts.id;
      if (gsi) {
        try {
          window.google.accounts.id.initialize({
            client_id: GOOGLE_CLIENT_ID,
            callback: handleCredential,
            auto_select: false,
            cancel_on_tap_outside: true,
            ux_mode: "popup",
          });
          window.google.accounts.id.renderButton($("google-signin"), {
            type: "standard",
            theme: "filled_black",
            size: "large",
            text: "signin_with",
            shape: "pill",
            logo_alignment: "left",
            locale: "ko",
            width: 264,
          });
        } catch (err) {
          hint.textContent = "Google 로그인을 초기화하지 못했어요: " + err.message;
        }
        return;
      }
      attempts += 1;
      if (attempts > 40) {
        hint.textContent = "Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.";
        return;
      }
      window.setTimeout(tryRender, 250);
    }
    tryRender();
  }

  function handleCredential(response) {
    if (!response || !response.credential) {
      $("login-hint").textContent = "Google 로그인 정보를 받지 못했어요. 다시 시도해 주세요.";
      return;
    }
    exchangeCredential(response.credential);
  }

  function exchangeCredential(credential) {
    var hint = $("login-hint");
    hint.textContent = "로그인 확인 중…";
    api("/api/auth/google", { method: "POST", body: { id_token: credential }, auth: false })
      .then(function (data) {
        var expiresAt = Date.now() + (Number(data.expires_in) > 0 ? Number(data.expires_in) : 86400) * 1000;
        state.session = {
          token: data.token,
          email: data.email,
          name: data.name || "",
          expiresAt: expiresAt,
        };
        saveSession(state.session);
        hint.textContent = "";
        enterApp();
      })
      .catch(function (err) {
        hint.textContent =
          err.status === 403
            ? "이 계정은 허용 목록에 없어요. 릴레이의 ALLOWED_EMAILS 를 확인해 주세요."
            : err.message;
      });
  }

  function enterApp() {
    $("login-screen").hidden = true;
    $("app-screen").hidden = false;
    $("user-email").textContent = (state.session && (state.session.email || state.session.name)) || "";
    switchTab(state.tab, true);
    renderOffice();
    renderRoom();
    startTimers();
    syncRoom({ quiet: true });
  }

  function showLogin(message) {
    $("app-screen").hidden = true;
    $("login-screen").hidden = false;
    if (message) $("login-hint").textContent = message;
  }

  function signOut(message) {
    stopTimers();
    state.session = null;
    state.office.messages = [];
    state.office.awaiting = {};
    state.room.items = [];
    state.room.signature = "";
    storageRemove(STORAGE.session);
    $("office-thread").textContent = "";
    $("room-thread").textContent = "";
    $("room-thread").dataset.ready = "";
    $("user-email").textContent = "";
    $("room-badge").hidden = true;
    showLogin(message || "");
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (err) {
        /* noop */
      }
    }
  }

  /* ── 타이머 ──────────────────────────────────────────────── */

  function startTimers() {
    stopTimers();
    state.office.timer = window.setInterval(pollOffice, OFFICE_POLL_MS);
    state.room.timer = window.setInterval(function () {
      syncRoom({ quiet: true });
    }, ROOM_SYNC_MS);
  }

  function stopTimers() {
    if (state.office.timer) window.clearInterval(state.office.timer);
    if (state.room.timer) window.clearInterval(state.room.timer);
    state.office.timer = null;
    state.room.timer = null;
  }

  /* ── 탭 · 대상 · 모드 ────────────────────────────────────── */

  function switchTab(tab, silent) {
    state.tab = tab === "room" ? "room" : "office";
    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i += 1) {
      var isActive = tabs[i].getAttribute("data-tab") === state.tab;
      tabs[i].classList.toggle("is-active", isActive);
      tabs[i].setAttribute("aria-selected", isActive ? "true" : "false");
    }
    $("panel-office").hidden = state.tab !== "office";
    $("panel-room").hidden = state.tab !== "room";
    $("panel-office").classList.toggle("is-active", state.tab === "office");
    $("panel-room").classList.toggle("is-active", state.tab === "room");
    if (state.tab === "room" && !silent) syncRoom({ quiet: true });
    if (state.tab === "office") {
      var thread = $("office-thread");
      thread.scrollTop = thread.scrollHeight;
    }
  }

  function applyTarget() {
    var segs = document.querySelectorAll("#target-picker .seg");
    for (var i = 0; i < segs.length; i += 1) {
      var isActive = segs[i].getAttribute("data-target") === state.target;
      segs[i].classList.toggle("is-active", isActive);
      segs[i].setAttribute("aria-checked", isActive ? "true" : "false");
    }
    $("office-input").placeholder =
      state.target === "pickle" ? "피클에게 한 가지만 지시해 보세요" : "뮤즈에게 한 가지만 물어보세요";
    setOfficeHint(
      state.target === "pickle"
        ? "피클이 답하면 화면에 띄우고 바로 확인 처리해요."
        : "보낸 질문의 답을 25초마다 확인해요."
    );
  }

  function setOfficeHint(text) {
    $("office-hint").textContent = text;
  }

  function applyMode() {
    var modes = document.querySelectorAll("#mode-toggle .mode");
    for (var i = 0; i < modes.length; i += 1) {
      modes[i].classList.toggle("is-active", modes[i].getAttribute("data-mode") === state.mode);
    }
    $("turn-pills").hidden = state.mode !== "meeting";
    var pills = document.querySelectorAll("#turn-pills .pill");
    for (var j = 0; j < pills.length; j += 1) {
      pills[j].classList.toggle("is-active", Number(pills[j].getAttribute("data-turns")) === state.turns);
    }
    $("room-input").placeholder =
      state.mode === "meeting"
        ? "회의 주제나 지시를 적으면 " + state.turns + "턴으로 이어서 물어봐요"
        : "뮤즈에게 한 가지만 물어보세요";
  }

  /* ── 탭 1 : 비서실 지시 ──────────────────────────────────── */

  function renderOffice() {
    var thread = $("office-thread");
    thread.textContent = "";
    var messages = state.office.messages;
    if (!messages.length) {
      var empty = make("div", "empty");
      empty.appendChild(make("strong", null, "비서실에 지시를 내려 보세요"));
      empty.appendChild(
        document.createTextNode(
          "대상(메타 뮤즈 · 피클)을 고르고 한 가지 질문을 보내면, 답이 오면 이 화면에 바로 떠요."
        )
      );
      thread.appendChild(empty);
      return;
    }
    var frag = document.createDocumentFragment();
    for (var i = 0; i < messages.length; i += 1) {
      frag.appendChild(officeRow(messages[i]));
    }
    thread.appendChild(frag);
    thread.scrollTop = thread.scrollHeight;
  }

  function officeRow(message) {
    if (message.role === "me") {
      var me = make("div", "msg msg--me");
      var meBody = make("div", "msg-body");
      meBody.appendChild(make("div", "msg-bubble", message.text));
      var meMeta = make("div", "msg-meta");
      if (message.at) meMeta.appendChild(make("span", null, formatTime(message.at)));
      meBody.appendChild(meMeta);
      me.appendChild(meBody);
      return me;
    }

    var key = message.agent === "pickle" ? "pickle" : "muse";
    var agent = AGENTS[key];
    var row = make("div", "msg msg--agent msg--" + key);
    row.appendChild(make("div", "avatar", agent.initial));
    var body = make("div", "msg-body");
    body.appendChild(make("div", "msg-name", agent.name));

    if (message.status === "error") {
      body.appendChild(make("div", "msg-bubble is-error", message.text));
    } else if (message.status === "done") {
      body.appendChild(make("div", "msg-bubble", message.text || "(답변이 비어 있어요)"));
    } else {
      body.appendChild(make("div", "msg-bubble", "…"));
      var row2 = make("div", "waiting");
      row2.appendChild(document.createTextNode("답변을 기다려요"));
      var dots = make("span", "dots");
      dots.setAttribute("aria-hidden", "true");
      dots.appendChild(make("i"));
      dots.appendChild(make("i"));
      dots.appendChild(make("i"));
      row2.appendChild(dots);
      body.appendChild(row2);
    }

    if (message.status === "done" && message.at) {
      var meta = make("div", "msg-meta");
      meta.appendChild(make("span", null, formatTime(message.at)));
      body.appendChild(meta);
    }
    row.appendChild(body);
    return row;
  }

  function sendOffice(text) {
    var target = state.target;
    setBusy("office", true);
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, source: target, meeting_turns: 1 },
    })
      .then(function (data) {
        var item = data.item || {};
        var id = item.id || "local-" + Date.now();
        state.office.messages.push({
          role: "me",
          text: text,
          at: item.created_at,
        });
        state.office.messages.push({
          role: "agent",
          agent: target === "pickle" ? "pickle" : "muse",
          itemId: id,
          status: item.status === "done" ? "done" : "pending",
          text: item.reply || "",
          at: item.replied_at || item.created_at,
        });
        if (item.status === "done") {
          sendAck(id);
        } else {
          state.office.awaiting[id] = true;
          setOfficeHint("답변을 기다리는 중이에요 · 25초마다 확인해요.");
        }
        renderOffice();
        pollOffice();
      })
      .catch(function (err) {
        if (err.status === 401) return;
        toast(err.message);
        state.office.messages.push({
          role: "agent",
          agent: target === "pickle" ? "pickle" : "muse",
          status: "error",
          text: err.message,
        });
        renderOffice();
      })
      .then(function () {
        setBusy("office", false);
      });
  }

  function pollOffice() {
    if (!state.session) return;
    var ids = Object.keys(state.office.awaiting);
    if (!ids.length) return;
    api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        var items = data.items || [];
        var changed = false;
        for (var i = 0; i < items.length; i += 1) {
          var item = items[i];
          if (!state.office.awaiting[item.id]) continue;
          if (item.status !== "done") continue;
          var target = null;
          for (var j = 0; j < state.office.messages.length; j += 1) {
            var message = state.office.messages[j];
            if (message.role === "agent" && message.itemId === item.id) {
              target = message;
              break;
            }
          }
          if (!target) continue;
          target.status = "done";
          target.text = item.reply || "(답변이 비어 있어요)";
          target.at = item.replied_at || target.at;
          delete state.office.awaiting[item.id];
          changed = true;
          sendAck(item.id);
        }
        if (changed) {
          renderOffice();
          setOfficeHint("답변을 받았어요. 화면에 띄우고 바로 확인 처리했어요.");
        } else if (!Object.keys(state.office.awaiting).length) {
          setOfficeHint("답변 확인 완료 · 다음 지시를 기다려요.");
        }
      })
      .catch(function (err) {
        if (err.status === 401) return;
        setOfficeHint("답변 확인 실패: " + err.message);
      });
  }

  /* ── 탭 2 : 에이전트 채팅방 ──────────────────────────────── */

  function isMeetingTurn(item) {
    return Number(item.max_turns) >= 2 && Number(item.turn_index) >= 1;
  }

  function isRelayTurn(item) {
    return isMeetingTurn(item) && Number(item.turn_index) >= 2;
  }

  function agentName(source) {
    return source === "pickle" ? "피클" : "메타 뮤즈";
  }

  function stripHeader(text) {
    var out = String(text || "");
    out = out.replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, "");
    var cut = out.indexOf("\n직전 답변:");
    if (cut >= 0) out = out.slice(0, cut);
    return out.trim();
  }

  function topicOf(item) {
    if (item.topic) return String(item.topic);
    var first = stripHeader(item.message).split("\n")[0];
    return first || "(주제 없음)";
  }

  function renderRoom() {
    var thread = $("room-thread");
    var wasAtBottom =
      !thread.dataset.ready ||
      thread.scrollHeight - thread.scrollTop - thread.clientHeight < 90;
    thread.textContent = "";
    thread.classList.toggle("is-compact", state.room.compact);

    var items = state.room.items;
    if (!items.length) {
      var empty = make("div", "empty");
      empty.appendChild(make("strong", null, "아직 대화가 없어요"));
      empty.appendChild(
        document.createTextNode(
          "1회 질문을 보내거나, 🤝 자동 회의를 켜고 주제를 던져 보세요. 피클과 메타 뮤즈가 번갈아 답해요."
        )
      );
      thread.appendChild(empty);
      thread.dataset.ready = "1";
      return;
    }

    var frag = document.createDocumentFragment();
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];

      if (isRelayTurn(item)) {
        frag.appendChild(relayBadge(item));
        if (item.reply) {
          frag.appendChild(agentBubble(item, item.reply));
        } else {
          frag.appendChild(waitingRow(agentName(item.source) + " 답변을 기다려요"));
        }
        continue;
      }

      var text = isMeetingTurn(item) ? topicOf(item) : String(item.message || "");
      frag.appendChild(myBubble(text, item));
      if (item.reply) {
        frag.appendChild(agentBubble(item, item.reply));
      } else {
        frag.appendChild(waitingRow(agentName(item.source) + " 답변을 기다려요"));
      }
    }
    thread.appendChild(frag);
    thread.dataset.ready = "1";
    if (wasAtBottom) thread.scrollTop = thread.scrollHeight;
  }

  function myBubble(text, item) {
    var row = make("div", "msg msg--me");
    var body = make("div", "msg-body");
    body.appendChild(make("div", "msg-bubble", text));
    var meta = make("div", "msg-meta");
    if (isMeetingTurn(item)) {
      meta.appendChild(make("span", "badge", "회의 " + item.turn_index + "/" + item.max_turns));
    }
    if (item.created_at) meta.appendChild(make("span", null, formatTime(item.created_at)));
    body.appendChild(meta);
    row.appendChild(body);
    return row;
  }

  function agentBubble(item, text) {
    var key = item.source === "pickle" ? "pickle" : "muse";
    var agent = AGENTS[key];
    var row = make("div", "msg msg--agent msg--" + key);
    row.appendChild(make("div", "avatar", agent.initial));
    var body = make("div", "msg-body");
    body.appendChild(make("div", "msg-name", agent.name));
    body.appendChild(make("div", "msg-bubble", text));
    var meta = make("div", "msg-meta");
    if (isMeetingTurn(item)) {
      meta.appendChild(make("span", "badge", "회의 " + item.turn_index + "/" + item.max_turns));
    }
    if (item.replied_at) meta.appendChild(make("span", null, formatTime(item.replied_at)));
    body.appendChild(meta);
    row.appendChild(body);
    return row;
  }

  function relayBadge(item) {
    var name = item.source === "pickle" ? AGENTS.pickle.label : AGENTS.muse.label;
    var node = make(
      "div",
      "relay-badge" + (item.status === "done" ? " is-done" : ""),
      "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + name +
        (item.status === "done" ? " 답변 도착" : "에게 전달 중")
    );
    return node;
  }

  function waitingRow(text) {
    var node = make("div", "waiting");
    node.appendChild(document.createTextNode(text));
    var dots = make("span", "dots");
    dots.setAttribute("aria-hidden", "true");
    dots.appendChild(make("i"));
    dots.appendChild(make("i"));
    dots.appendChild(make("i"));
    node.appendChild(dots);
    return node;
  }

  function setRoomStatus(text, isError) {
    var node = $("room-status");
    node.textContent = text;
    node.classList.toggle("is-error", Boolean(isError));
  }

  function updateRoomStatus(items) {
    var pending = 0;
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].status === "pending") pending += 1;
    }
    var badge = $("room-badge");
    if (pending > 0) {
      badge.hidden = false;
      badge.textContent = String(pending);
    } else {
      badge.hidden = true;
    }
    if (pending > 0) {
      setRoomStatus("다음 답변을 기다려요 · " + pending + "건 대기", false);
    } else {
      var now = formatTime(new Date().toISOString());
      setRoomStatus("동기화됨" + (now ? " · " + now : ""), false);
    }
  }

  function syncRoom(options) {
    var opts = options || {};
    if (!state.session || state.room.syncing) return Promise.resolve();
    state.room.syncing = true;
    setRoomStatus("동기화 중…", false);
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        var items = data.items || [];
        var signature = items
          .map(function (item) {
            return item.id + ":" + item.status + ":" + (item.acked ? "1" : "0");
          })
          .join("|");
        var changed = signature !== state.room.signature;
        state.room.items = items;
        state.room.signature = signature;
        updateRoomStatus(items);
        if (changed || opts.force) renderRoom();
        for (var i = 0; i < items.length; i += 1) {
          var item = items[i];
          if (item.status === "done" && !item.acked) sendAck(item.id);
        }
      })
      .catch(function (err) {
        if (err.status === 401) return;
        setRoomStatus("동기화 실패 · " + err.message, true);
      })
      .then(function () {
        state.room.syncing = false;
      });
  }

  function sendRoom(text) {
    var meeting = state.mode === "meeting";
    setBusy("room", true);
    api("/api/muse-chat/send", {
      method: "POST",
      body: {
        message: text,
        source: "web",
        meeting_turns: meeting ? state.turns : 1,
      },
    })
      .then(function (data) {
        if (meeting && data.meeting) {
          toast("자동 회의 " + data.meeting.max_turns + "턴을 시작했어요");
        }
        setRoomStatus("다음 답변을 기다려요", false);
        return syncRoom({ force: true });
      })
      .catch(function (err) {
        if (err.status === 401) return;
        toast(err.message);
      })
      .then(function () {
        setBusy("room", false);
      });
  }

  function tidyRoom() {
    if (state.room.compact) {
      toast("이미 정리된 상태예요");
      return;
    }
    state.room.compact = true;
    renderRoom();
    toast("답변 위주로 정리했어요");
  }

  function undoRoom() {
    if (!state.room.compact) {
      toast("되돌릴 정리가 없어요");
      return;
    }
    state.room.compact = false;
    renderRoom();
    toast("정리하기 전으로 되돌렸어요");
  }

  /* ── 공통 UI 상태 ────────────────────────────────────────── */

  function setBusy(which, busy) {
    var input = $(which === "office" ? "office-input" : "room-input");
    var button = $(which === "office" ? "office-send" : "room-send");
    input.disabled = busy;
    button.disabled = busy;
  }

  /* ── 이벤트 배선 ─────────────────────────────────────────── */

  function wireEvents() {
    $("logout-btn").addEventListener("click", function () {
      signOut("로그아웃했어요.");
    });

    var tabs = document.querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].addEventListener("click", function (event) {
        switchTab(event.currentTarget.getAttribute("data-tab"));
      });
    }

    var segs = document.querySelectorAll("#target-picker .seg");
    for (var j = 0; j < segs.length; j += 1) {
      segs[j].addEventListener("click", function (event) {
        var value = event.currentTarget.getAttribute("data-target");
        state.target = value === "pickle" ? "pickle" : "agent-room";
        storageSet(STORAGE.target, state.target);
        applyTarget();
      });
    }

    var modes = document.querySelectorAll("#mode-toggle .mode");
    for (var k = 0; k < modes.length; k += 1) {
      modes[k].addEventListener("click", function (event) {
        state.mode = event.currentTarget.getAttribute("data-mode") === "meeting" ? "meeting" : "single";
        storageSet(STORAGE.mode, state.mode);
        applyMode();
      });
    }

    var pills = document.querySelectorAll("#turn-pills .pill");
    for (var m = 0; m < pills.length; m += 1) {
      pills[m].addEventListener("click", function (event) {
        var value = Number(event.currentTarget.getAttribute("data-turns"));
        state.turns = [4, 6, 8].indexOf(value) >= 0 ? value : 4;
        storageSet(STORAGE.turns, String(state.turns));
        applyMode();
      });
    }

    $("office-form").addEventListener("submit", function (event) {
      event.preventDefault();
      var input = $("office-input");
      var text = input.value.trim();
      if (!text) return;
      input.value = "";
      autoGrow(input);
      sendOffice(text);
    });

    $("room-form").addEventListener("submit", function (event) {
      event.preventDefault();
      var input = $("room-input");
      var text = input.value.trim();
      if (!text) return;
      input.value = "";
      autoGrow(input);
      sendRoom(text);
    });

    ["office-input", "room-input"].forEach(function (id) {
      var input = $(id);
      input.addEventListener("input", function () {
        autoGrow(input);
      });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          input.form.requestSubmit();
        }
      });
    });

    $("tidy-btn").addEventListener("click", tidyRoom);
    $("undo-btn").addEventListener("click", undoRoom);

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && state.session) {
        pollOffice();
        syncRoom({ quiet: true });
      }
    });
  }

  /* ── 시작 ────────────────────────────────────────────────── */

  function init() {
    state.session = loadSession();
    state.target = storageGet(STORAGE.target) === "pickle" ? "pickle" : "agent-room";
    state.mode = storageGet(STORAGE.mode) === "meeting" ? "meeting" : "single";
    var storedTurns = Number(storageGet(STORAGE.turns));
    state.turns = [4, 6, 8].indexOf(storedTurns) >= 0 ? storedTurns : 4;

    wireEvents();
    applyTarget();
    applyMode();
    initGoogleSignIn();

    if (state.session) {
      enterApp();
    } else {
      showLogin("");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
