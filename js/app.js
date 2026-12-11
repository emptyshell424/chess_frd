(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var KEY_PID = "yiyou_player_id";
  var KEY_NICK = "yiyou_nickname";

  var POLL_MS = 900;          // 房间状态轮询间隔
  var REQ_TIMEOUT_MS = 8000;  // 单次请求超时，防止轮询标志永久卡死
  var HEARTBEAT_MS = 6000;    // 玩家座位心跳间隔
  var SEAT_TTL_MS = 25000;    // 超过该时长无心跳，座位视为空位可被接管
  var MAX_HISTORY = 200;
  var MAX_CHAT = 60;
  var SVGNS = "http://www.w3.org/2000/svg";

  var playerId = "";
  var nickname = "";
  var currentCode = null;
  var currentState = null;
  var role = "spectator";
  var selected = null;

  var pollTimer = null;
  var heartbeatTimer = null;
  var inflightToken = -1;   // 正在进行的轮询所属房间令牌
  var roomToken = 0;        // 每次进出房间自增，用于丢弃过期异步响应

  var pendingNameAction = null;
  var renameMode = false;
  var toastTimer = null;
  var lastSoundMoveCount = null;
  var lastSoundStatus = null;

  // 增量渲染缓存
  var boardKind = null;
  var boardPerspective = "p1";
  var stoneEls = {};
  var pieceEls = {};
  var hintSig = "";
  var decorSig = "";
  var hitPlayable = null;
  var movesSig = "";
  var chatSig = "";
  var seatSig = "";

  /* ---------------- 工具 ---------------- */

  function isInt(n) {
    return typeof n === "number" && isFinite(n) && Math.floor(n) === n;
  }

  function sget(k) {
    try { return localStorage.getItem(k); } catch (e) { return null; }
  }

  function sset(k, v) {
    try { localStorage.setItem(k, v); return true; } catch (e) { return false; }
  }

  function genId() {
    try {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    } catch (e) {}
    return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function genCode() {
    var chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    var out = "";
    var buf = new Uint32Array(6);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(buf);
    for (var i = 0; i < 6; i++) {
      out += chars[buf[i] % chars.length];
    }
    return out;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error("请求超时")); }, ms);
      promise.then(function (v) { clearTimeout(timer); resolve(v); },
                   function (e) { clearTimeout(timer); reject(e); });
    });
  }

  function toast(msg, isError) {
    var el = $("#toast");
    el.textContent = msg;
    el.className = "toast" + (isError ? " error" : "");
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2800);
  }

  function basePath() { return location.origin + location.pathname; }

  // 发布链接带有 sharecode 访问凭据，生成房间链接时必须保留，否则朋友打开会得到「链接不完整」。
  function appUrl(code) {
    var u = new URL(basePath());
    var sc = new URLSearchParams(location.search).get("sharecode");
    if (sc) u.searchParams.set("sharecode", sc);
    if (code) u.searchParams.set("room", String(code).toUpperCase());
    else u.searchParams.delete("room");
    return u.toString();
  }

  function roomUrl(code) { return appUrl(code); }

  function copyText(text, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg); }, function () { fallbackCopy(text, okMsg); });
    } else {
      fallbackCopy(text, okMsg);
    }
  }

  function fallbackCopy(text, okMsg) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast(okMsg); }
    catch (e) { toast("复制失败，请手动复制", true); }
    document.body.removeChild(ta);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (m) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m];
    });
  }

  function checkCloud() {
    if (!window.CLOUD_READY || !window.cloud) {
      toast("连接组件未能加载，请刷新页面重试", true);
      return false;
    }
    return true;
  }

  function gameName(game) { return game === "xiangqi" ? "中国象棋" : "五子棋"; }

  function colLetter(c) { return String.fromCharCode(65 + c); }
  function gomokuCoord(c, r) { return colLetter(c) + (r + 1); }
  function xiangqiCoord(c, r) { return colLetter(c) + (10 - r); }

  function confirmAction(title, text, okLabel) {
    return new Promise(function (resolve) {
      var modal = $("#confirm-modal");
      var okBtn = $("#confirm-ok");
      var cancelBtn = $("#confirm-cancel");
      $("#confirm-title").textContent = title;
      $("#confirm-text").textContent = text;
      okBtn.textContent = okLabel || "确定";
      modal.hidden = false;

      function done(v) {
        modal.hidden = true;
        okBtn.removeEventListener("click", onOk);
        cancelBtn.removeEventListener("click", onCancel);
        modal.removeEventListener("click", onBackdrop);
        document.removeEventListener("keydown", onKey);
        resolve(v);
      }
      function onOk() { done(true); }
      function onCancel() { done(false); }
      function onBackdrop(e) { if (e.target === modal) done(false); }
      function onKey(e) { if (e.key === "Escape") done(false); }

      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      modal.addEventListener("click", onBackdrop);
      document.addEventListener("keydown", onKey);
      okBtn.focus();
    });
  }

  /* ---------------- 视图与身份 ---------------- */

  function showHome(push) {
    stopPoll();
    stopHeartbeat();
    roomToken++;
    currentCode = null;
    currentState = null;
    selected = null;
    role = "spectator";
    resetBoard();
    movesSig = "";
    chatSig = "";
    seatSig = "";
    lastSoundMoveCount = null;
    lastSoundStatus = null;
    $("#room-view").hidden = true;
    $("#home-view").hidden = false;
    if (push) history.pushState({ code: null }, "", appUrl(null));
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function updateNickChip() {
    var chip = $("#nickname-chip");
    if (nickname) {
      chip.textContent = nickname;
      chip.hidden = false;
    } else {
      chip.hidden = true;
    }
  }

  function updateSoundButton() {
    var btn = $("#sound-btn");
    if (!btn || !window.ChessSound) return;
    var on = window.ChessSound.isEnabled();
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", on ? "关闭音效" : "开启音效");
    btn.title = on ? "关闭音效" : "开启音效";
    var onIcon = $(".sound-on", btn);
    var offIcon = $(".sound-off", btn);
    if (onIcon) onIcon.toggleAttribute("hidden", !on);
    if (offIcon) offIcon.toggleAttribute("hidden", on);
  }

  function requireName(action) {
    if (nickname) { action(); return; }
    renameMode = false;
    pendingNameAction = action;
    $("#name-input").value = "";
    $("#name-modal").hidden = false;
    setTimeout(function () { $("#name-input").focus(); }, 60);
  }

  function openRename() {
    renameMode = true;
    pendingNameAction = null;
    $("#name-input").value = nickname;
    $("#name-modal").hidden = false;
    setTimeout(function () { $("#name-input").select(); }, 60);
  }

  function submitName(e) {
    e.preventDefault();
    var val = $("#name-input").value.trim().slice(0, 12);
    if (!val) return;
    var wasRename = renameMode;
    nickname = val;
    sset(KEY_NICK, nickname);
    updateNickChip();
    $("#name-modal").hidden = true;
    renameMode = false;
    var act = pendingNameAction;
    pendingNameAction = null;

    if (wasRename && currentState && currentCode) {
      mutate(function (st) {
        var mine = myRoleIn(st);
        if (!mine || !st.players[mine]) return false;
        st.players[mine].name = nickname;
        return true;
      }).catch(function () {});
    }
    if (act) act();
  }

  /* ---------------- 状态校验 ---------------- */

  // 房间状态完全来自可被任意客户端写入的数据库，读取时必须校验结构，
  // 否则畸形数据会直接抛异常导致整个房间无法渲染。
  function normalizeState(raw, fallbackGame) {
    if (!raw || typeof raw !== "object") return null;

    var game = raw.game === "xiangqi" || raw.game === "gomoku"
      ? raw.game
      : (fallbackGame === "xiangqi" ? "xiangqi" : (fallbackGame === "gomoku" ? "gomoku" : null));
    if (!game) return null;

    var rows = game === "xiangqi" ? Xiangqi.ROWS : Gomoku.SIZE;
    var cols = game === "xiangqi" ? Xiangqi.COLS : Gomoku.SIZE;

    if (!Array.isArray(raw.board) || raw.board.length !== rows) return null;
    var board = [];
    for (var r = 0; r < rows; r++) {
      var srcRow = raw.board[r];
      if (!Array.isArray(srcRow) || srcRow.length !== cols) return null;
      var row = new Array(cols);
      for (var c = 0; c < cols; c++) {
        var v = srcRow[c];
        if (game === "gomoku") {
          if (v !== 0 && v !== 1 && v !== 2) return null;
          row[c] = v;
        } else {
          if (v === null) { row[c] = null; continue; }
          if (!v || typeof v !== "object") return null;
          if (v.side !== Xiangqi.RED && v.side !== Xiangqi.BLACK) return null;
          if (typeof v.type !== "string" || !Xiangqi.NAMES[v.side] || !Xiangqi.NAMES[v.side][v.type]) return null;
          row[c] = { side: v.side, type: v.type };
        }
      }
      board.push(row);
    }

    var status = raw.status === "waiting" || raw.status === "playing" || raw.status === "finished"
      ? raw.status : "waiting";

    var winner = null;
    if (game === "gomoku" && (raw.winner === 1 || raw.winner === 2)) winner = raw.winner;
    if (game === "xiangqi" && (raw.winner === Xiangqi.RED || raw.winner === Xiangqi.BLACK)) winner = raw.winner;

    var turn;
    if (game === "gomoku") turn = raw.turn === 2 ? 2 : 1;
    else turn = raw.turn === Xiangqi.BLACK ? Xiangqi.BLACK : Xiangqi.RED;

    var players = { p1: null, p2: null };
    ["p1", "p2"].forEach(function (k) {
      var p = raw.players && raw.players[k];
      if (p && typeof p === "object" && typeof p.id === "string" && p.id) {
        players[k] = {
          id: p.id,
          name: (typeof p.name === "string" && p.name ? p.name : "棋友").slice(0, 12),
          seen: isInt(p.seen) ? p.seen : 0
        };
      }
    });

    var history = [];
    if (Array.isArray(raw.history)) {
      for (var i = 0; i < raw.history.length && history.length < MAX_HISTORY; i++) {
        var h = raw.history[i];
        if (h && typeof h === "object" && typeof h.text === "string") {
          history.push({ by: h.by === "p2" ? "p2" : "p1", text: h.text.slice(0, 40) });
        }
      }
    }

    var chat = [];
    if (Array.isArray(raw.chat)) {
      for (var j = raw.chat.length - 1; j >= 0 && chat.length < MAX_CHAT; j--) {
        var m = raw.chat[j];
        if (m && typeof m === "object" && typeof m.text === "string") {
          chat.unshift({
            by: m.by === "sys" ? "sys" : (m.by === "p1" || m.by === "p2" ? m.by : "spectator"),
            name: typeof m.name === "string" ? m.name.slice(0, 12) : "",
            text: m.text.slice(0, 80),
            at: isInt(m.at) ? m.at : 0
          });
        }
      }
    }

    var lastMove = null;
    if (raw.lastMove && typeof raw.lastMove === "object") {
      if (game === "gomoku" && isInt(raw.lastMove.r) && isInt(raw.lastMove.c)) {
        lastMove = { r: raw.lastMove.r, c: raw.lastMove.c };
      } else if (game === "xiangqi" && isInt(raw.lastMove.fr) && isInt(raw.lastMove.fc) &&
                 isInt(raw.lastMove.tr) && isInt(raw.lastMove.tc)) {
        lastMove = { fr: raw.lastMove.fr, fc: raw.lastMove.fc, tr: raw.lastMove.tr, tc: raw.lastMove.tc };
      }
    }

    return {
      game: game,
      board: board,
      turn: turn,
      status: status,
      winner: winner,
      endReason: typeof raw.endReason === "string" ? raw.endReason : null,
      lastMove: lastMove,
      moveCount: isInt(raw.moveCount) && raw.moveCount >= 0 ? raw.moveCount : history.length,
      history: history,
      chat: chat,
      players: players,
      version: 0,
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString()
    };
  }

  /* ---------------- 数据库 ---------------- */

  function fetchRoom(code) {
    var c = code || currentCode;
    var token = roomToken;
    if (!c) return Promise.resolve(null);
    var req = cloud.database.from("rooms").select("*").eq("code", c).maybeSingle();
    return withTimeout(req, REQ_TIMEOUT_MS).then(function (res) {
      if (res.error) throw res.error;
      if (token !== roomToken) return null;              // 已切换房间，丢弃过期响应
      if (!res.data || !res.data.state) return null;
      var st = normalizeState(res.data.state, res.data.game);
      if (!st) throw new Error("房间数据已损坏");
      st.version = isInt(res.data.version) ? res.data.version : 0;
      return st;
    });
  }

  // 乐观并发更新：失败自动重试，避免两人同时落子互相覆盖
  function mutate(fn) {
    var code = currentCode;
    var token = roomToken;
    var attempt = 0;
    if (!code) return Promise.reject(new Error("不在房间中"));

    function run() {
      return fetchRoom(code).then(function (st) {
        if (!st) throw new Error("房间不存在或已被清理");
        if (token !== roomToken) throw new Error("已离开房间");
        var next = JSON.parse(JSON.stringify(st));
        var changed = fn(next);
        if (changed === false) return next;
        next.version = st.version + 1;
        next.updatedAt = new Date().toISOString();
        return cloud.database.from("rooms")
          .update({ state: next, version: next.version, updated_at: next.updatedAt })
          .eq("code", code)
          .eq("version", st.version)
          .select()
          .then(function (upd) {
            if (upd.error) throw upd.error;
            if (upd.data && upd.data.length) {
              if (token === roomToken) currentState = next;
              return next;
            }
            if (attempt >= 5) throw new Error("房间繁忙，请稍后重试");
            attempt++;
            return sleep(120 + attempt * 90).then(run);
          });
      });
    }
    return run();
  }

  /* ---------------- 座位 ---------------- */

  function seatAlive(seat) {
    if (!seat || !seat.id) return false;
    if (!seat.seen) return true;                       // 兼容没有心跳字段的旧房间
    return Date.now() - seat.seen < SEAT_TTL_MS;
  }

  // 以 playerId 为准判断实际占有的座位，不依赖可能过期的本地 role 变量
  function myRoleIn(st) {
    if (!st || !st.players) return null;
    if (st.players.p1 && st.players.p1.id === playerId) return "p1";
    if (st.players.p2 && st.players.p2.id === playerId) return "p2";
    return null;
  }

  function freeRoleIn(st) {
    if (!st || !st.players) return null;
    if (!seatAlive(st.players.p1)) return "p1";
    if (!seatAlive(st.players.p2)) return "p2";
    return null;
  }

  function syncMySeat() {
    var st = currentState;
    if (!st) return Promise.resolve(false);

    var mine = myRoleIn(st);
    if (mine) { role = mine; return afterSeat(st); }

    var free = freeRoleIn(st);
    if (!free) { role = "spectator"; return afterSeat(st); }

    return mutate(function (s) {
      if (freeRoleIn(s) !== free) return false;        // 座位刚被别人抢占
      s.players[free] = { id: playerId, name: nickname, seen: Date.now() };
      return true;
    }).then(function (s) {
      role = myRoleIn(s) || "spectator";
      if (role === "spectator") toast("座位刚被占用，你现在进入观战席");
      return afterSeat(s);
    });
  }

  function afterSeat(st) {
    currentState = st;
    if (st.status === "waiting" && seatAlive(st.players.p1) && seatAlive(st.players.p2)) {
      return mutate(function (s) {
        if (s.status !== "waiting") return false;
        s.status = "playing";
        s.chat = (s.chat || []).concat([{ by: "sys", text: "对局开始，执先手方请落子。", at: Date.now() }]);
        return true;
      }).then(function (s) { currentState = s; return true; });
    }
    return Promise.resolve(true);
  }

  function touchSeat() {
    if (!currentCode || !currentState) return;
    var mine = myRoleIn(currentState);
    if (!mine) return;
    mutate(function (st) {
      if (myRoleIn(st) !== mine) return false;
      var seat = st.players[mine];
      if (!seat) return false;
      var now = Date.now();
      if (seat.seen && now - seat.seen < HEARTBEAT_MS / 2) return false;
      seat.seen = now;
      return true;
    }).catch(function () {});
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(touchSeat, HEARTBEAT_MS);
    touchSeat();
  }

  function stopHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  /* ---------------- 轮询 ---------------- */

  function startPoll() {
    stopPoll();
    pollTimer = setInterval(poll, POLL_MS);
    poll();
  }

  function stopPoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    inflightToken = -1;
  }

  function poll() {
    if (!currentCode || inflightToken === roomToken) return;
    var token = roomToken;
    inflightToken = token;
    fetchRoom(currentCode).then(function (st) {
      if (token !== roomToken) return;
      if (!st) { setSync(false); return; }
      var cur = currentState;
      // 版本号更低的响应是过期数据，直接丢弃，避免界面状态回滚
      if (cur && st.version < cur.version) { setSync(true); return; }
      var changed = !cur ||
        st.version !== cur.version ||
        JSON.stringify(st) !== JSON.stringify(cur);
      if (changed) {
        currentState = st;
        renderRoom();
      } else if (seatLivenessSig(st) !== seatSig) {
        if ((myRoleIn(st) || "spectator") !== role) renderRoom();   // 身份变化时同时翻转视角
        else renderSeats(st);                                      // 状态未变但有人离线/上线
      }
      setSync(true);
    }).catch(function () {
      if (token === roomToken) setSync(false);
    }).then(function () {
      if (inflightToken === token) inflightToken = -1;
    });
  }

  // 座位在线状态由时间决定，需要独立于状态版本刷新
  function seatLivenessSig(st) {
    if (!st || !st.players) return "";
    var a = seatAlive(st.players.p1) ? 1 : 0;
    var b = seatAlive(st.players.p2) ? 1 : 0;
    return a + "" + b + (myRoleIn(st) || "s");
  }

  function setSync(ok) {
    var el = $("#sync-badge");
    el.textContent = ok ? "已同步" : "连接中断";
    el.className = "badge badge-sync" + (ok ? "" : " error");
  }

  /* ---------------- 房间 ---------------- */

  function initialState(game) {
    var base = game === "xiangqi" ? Xiangqi.createState() : Gomoku.createState();
    return {
      game: game,
      board: base.board,
      turn: base.turn,
      status: "waiting",
      winner: null,
      endReason: null,
      lastMove: null,
      moveCount: 0,
      history: [],
      chat: [],
      players: { p1: null, p2: null },
      version: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  function createRoom(game) {
    if (!checkCloud()) return;
    var tries = 0;
    function attempt() {
      var code = genCode();
      var st = initialState(game);
      st.players.p1 = { id: playerId, name: nickname, seen: Date.now() };
      return cloud.database.from("rooms")
        .insert({ code: code, game: game, state: st, version: 0 })
        .select()
        .then(function (res) {
          if (res.error) {
            if (res.error.code === "23505" && tries++ < 5) return attempt();
            throw res.error;
          }
          openRoom(code, true);
        })
        .catch(function (e) {
          console.error("create room failed", e && e.message);
          toast("创建房间失败，请重试", true);
        });
    }
    attempt();
  }

  function openRoom(code, push) {
    if (!checkCloud()) return;
    code = String(code || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) { toast("房间号应为 6 位字母或数字", true); return; }

    stopPoll();
    stopHeartbeat();
    roomToken++;
    var token = roomToken;

    currentCode = code;
    currentState = null;
    selected = null;
    role = "spectator";
    resetBoard();
    movesSig = "";
    chatSig = "";
    seatSig = "";
    lastSoundMoveCount = null;
    lastSoundStatus = null;

    $("#room-code").textContent = code;
    $("#home-view").hidden = true;
    $("#room-view").hidden = false;
    $("#status-text").textContent = "正在连接房间…";
    if (push) history.pushState({ code: code }, "", appUrl(code));

    fetchRoom(code).then(function (st) {
      if (token !== roomToken) return null;
      if (!st) {
        toast("没找到这个房间，检查一下房间号？", true);
        showHome(true);
        return null;
      }
      currentState = st;
      $("#room-game-name").textContent = gameName(st.game);
      return syncMySeat();
    }).then(function (ok) {
      if (token !== roomToken || !ok) return;
      renderRoom();
      startPoll();
      startHeartbeat();
    }).catch(function (e) {
      if (token !== roomToken) return;
      console.error("open room failed", e && e.message);
      toast(e.message || "连接房间失败，请刷新重试", true);
      showHome(true);
    });
  }

  /* ---------------- 渲染 ---------------- */

  function outcomeOf(st) {
    var key = null;
    if (st.winner !== null && st.winner !== undefined) {
      key = st.game === "xiangqi"
        ? (st.winner === Xiangqi.RED ? "p1" : "p2")
        : (st.winner === 1 ? "p1" : "p2");
    }
    var reason = "";
    if (st.endReason === "checkmate") reason = "绝杀";
    else if (st.endReason === "stalemate") reason = "困毙";
    else if (st.endReason === "resign") reason = "认输";
    else if (st.endReason === "draw") reason = "棋盘已满";
    else if (st.endReason === "win") reason = "五连";
    return { key: key, reason: reason };
  }

  function safeCount(n) {
    var v = parseInt(n, 10);
    return isFinite(v) && v > 0 ? v : 0;
  }

  function syncSoundWithState(st) {
    if (!window.ChessSound) return;
    var count = safeCount(st.moveCount);
    if (lastSoundMoveCount === null) {
      lastSoundMoveCount = count;
      lastSoundStatus = st.status;
      return;
    }
    var prevStatus = lastSoundStatus;
    if (st.status === "finished" && prevStatus !== "finished") {
      window.ChessSound.play("finish");
    } else if (count > lastSoundMoveCount) {
      var kind = "move";
      if (st.game === "xiangqi" && st.status === "playing" && Xiangqi.inCheck(st.board, st.turn)) kind = "check";
      window.ChessSound.play(kind);
    } else if (st.status === "playing" && prevStatus !== "playing") {
      window.ChessSound.play("start");
    }
    lastSoundMoveCount = count;
    lastSoundStatus = st.status;
  }

  // 座位区单独渲染：座位是否离线由时间决定，状态未变化时也需要刷新
  function renderSeats(st) {
    if (!st) return;
    var game = st.game;
    var myRole = myRoleIn(st) || "spectator";
    var isPlayer = myRole !== "spectator";
    var p1 = st.players && st.players.p1;
    var p2 = st.players && st.players.p2;
    var labels = game === "xiangqi"
      ? { p1: "红方 · 先手", p2: "黑方" }
      : { p1: "黑棋 · 先手", p2: "白棋" };

    setSeat("#seat-p1", p1, labels.p1, game === "xiangqi" ? "red" : "dark", st, "p1", myRole);
    setSeat("#seat-p2", p2, labels.p2, game === "xiangqi" ? "dark" : "light", st, "p2", myRole);

    $("#spectator-badge").hidden = isPlayer;
    $("#room-controls").hidden = !isPlayer;
    $("#resign-btn").hidden = !isPlayer || st.status !== "playing";
    seatSig = seatLivenessSig(st);
  }

  function renderRoom() {
    if (!currentState) return;
    var st = currentState;
    syncSoundWithState(st);
    var game = st.game;
    role = myRoleIn(st) || "spectator";
    var isPlayer = role !== "spectator";

    var p1 = st.players && st.players.p1;
    var p2 = st.players && st.players.p2;
    var labels = game === "xiangqi"
      ? { p1: "红方 · 先手", p2: "黑方" }
      : { p1: "黑棋 · 先手", p2: "白棋" };

    renderSeats(st);

    var perspectiveBadge = $("#perspective-badge");
    perspectiveBadge.hidden = !isPlayer;
    if (isPlayer) {
      perspectiveBadge.textContent = game === "xiangqi"
        ? (role === "p2" ? "黑方视角" : "红方视角")
        : (role === "p2" ? "白棋视角" : "黑棋视角");
    }

    var moveCount = safeCount(st.moveCount);
    var turnLabel = "";
    if (st.status === "waiting") {
      turnLabel = "等待对手加入";
      $("#status-text").textContent = p1 && p2 ? "即将开始…" : "把房间链接发给朋友，对方打开即可入座。";
    } else if (st.status === "finished") {
      var oc = outcomeOf(st);
      turnLabel = oc.key ? "对局结束 · " + labels[oc.key] + "获胜" : "对局结束 · 平局";
      $("#status-text").textContent = "本局共 " + moveCount + " 手" +
        (oc.reason ? "，" + oc.reason : "") + "。可以再来一局。";
    } else {
      var sideKey = game === "xiangqi"
        ? (st.turn === Xiangqi.RED ? "p1" : "p2")
        : (st.turn === 1 ? "p1" : "p2");
      turnLabel = (sideKey === role ? "轮到你落子 · " : "等待对方落子 · ") + labels[sideKey];
      $("#status-text").textContent = isPlayer
        ? (sideKey === role ? "现在轮到你，点击棋盘落子。" : "对手正在思考…")
        : "观战中：棋谱与落子实时同步。";
    }
    $("#turn-indicator").innerHTML = '<span class="pulse"></span> ' + escapeHtml(turnLabel);

    if (game === "xiangqi") renderXiangqi(st);
    else renderGomoku(st);

    renderOverlay(st, isPlayer);
    renderMoves(st);
    renderChat(st);
  }

  function setSeat(sel, player, label, avatarKind, st, seatKey, myRole) {
    var el = $(sel);
    var avatar = $(".avatar", el);
    var nameEl = $(".seat-name", el);
    var labelEl = $(".seat-label", el);
    var dot = $(".turn-dot", el);

    var alive = seatAlive(player);
    avatar.className = "avatar avatar-" + avatarKind;
    avatar.textContent = player && player.name ? player.name.slice(0, 1) : "?";
    nameEl.textContent = player ? (alive ? player.name : player.name + "（已离开）") : "等待加入";
    labelEl.textContent = label;
    el.classList.toggle("me", seatKey === myRole);
    el.classList.toggle("is-away", !!player && !alive);
    var active = false;
    if (st.status === "playing") {
      active = st.game === "xiangqi"
        ? (st.turn === Xiangqi.RED ? seatKey === "p1" : seatKey === "p2")
        : (st.turn === 1 ? seatKey === "p1" : seatKey === "p2");
    }
    el.classList.toggle("is-turn", active);
    dot.hidden = !active;
  }

  function renderOverlay(st, isPlayer) {
    var ov = $("#board-overlay");
    var html = "";
    var moveCount = safeCount(st.moveCount);
    if (st.status === "waiting") {
      html = '<div class="overlay-card"><div class="overlay-seal">待</div>' +
        '<h3>等待对手入座</h3>' +
        '<p>房间号 <strong>' + escapeHtml(currentCode) + '</strong><br>把链接发给朋友，对方点开就能开局。</p>' +
        '<button class="btn btn-primary btn-sm" data-act="share">复制邀请链接</button></div>';
    } else if (st.status === "finished") {
      var oc = outcomeOf(st);
      var side = oc.key
        ? (st.game === "xiangqi"
            ? (oc.key === "p1" ? "红方" : "黑方")
            : (oc.key === "p1" ? "黑棋" : "白棋")) + "获胜"
        : "平局";
      html = '<div class="overlay-card"><div class="overlay-seal">' + (oc.key ? "胜" : "和") + '</div>' +
        '<h3>' + side + '</h3>' +
        '<p>共 ' + escapeHtml(String(moveCount)) + ' 手' +
        (oc.reason ? " · " + escapeHtml(oc.reason) : "") + ' · 好棋！</p>' +
        (isPlayer ? '<button class="btn btn-primary btn-sm" data-act="restart">再来一局</button>' : '') +
        '<button class="btn btn-outline btn-sm" data-act="home">返回大厅</button></div>';
    }
    ov.innerHTML = html;
    ov.hidden = !html;
  }

  // 内容未变化时不重建 DOM，并保留用户当前的滚动位置
  function renderList(list, sig, build) {
    if (list.dataset.sig === sig) return;
    list.dataset.sig = sig;
    var nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    var prevTop = list.scrollTop;
    list.innerHTML = "";
    build();
    list.scrollTop = nearBottom ? list.scrollHeight : prevTop;
  }

  function renderMoves(st) {
    var list = $("#move-list");
    var history = st.history || [];
    $("#move-count").textContent = history.length + " 手";
    var names = st.players
      ? [st.players.p1 && st.players.p1.name, st.players.p2 && st.players.p2.name]
      : [];
    var sig = JSON.stringify(history) + JSON.stringify(names);
    renderList(list, sig, function () {
      if (!history.length) {
        list.innerHTML = '<p class="empty-note">落子后这里会记录每一步</p>';
        return;
      }
      history.forEach(function (m, i) {
        var row = document.createElement("div");
        row.className = "move-row";
        var idx = document.createElement("span");
        idx.className = "move-index";
        idx.textContent = (i + 1) + ".";
        var side = document.createElement("span");
        side.className = "move-side " + (m.by === "p1" ? "p1" : "p2");
        var player = st.players && st.players[m.by];
        side.textContent = player && player.name ? player.name : (m.by === "p1" ? "先手" : "后手");
        var txt = document.createElement("span");
        txt.className = "move-text";
        txt.textContent = m.text;
        row.appendChild(idx); row.appendChild(side); row.appendChild(txt);
        list.appendChild(row);
      });
    });
  }

  function renderChat(st) {
    var list = $("#chat-list");
    var chat = st.chat || [];
    $("#chat-count").textContent = chat.length + " 条";
    var sig = JSON.stringify(chat);
    renderList(list, sig, function () {
      if (!chat.length) {
        list.innerHTML = '<p class="empty-note">和大家打个招呼吧</p>';
        return;
      }
      chat.slice(-40).forEach(function (m) {
        var row = document.createElement("div");
        row.className = "chat-msg" + (m.by === "sys" ? " sys" : "");
        if (m.by === "sys") {
          row.textContent = "· " + m.text;
        } else {
          var strong = document.createElement("strong");
          strong.textContent = m.name ? m.name + "：" : "棋友：";
          var span = document.createElement("span");
          span.textContent = m.text;
          row.appendChild(strong); row.appendChild(span);
        }
        list.appendChild(row);
      });
    });
  }

  /* ---------------- 棋盘：增量渲染 ---------------- */

  // 逻辑坐标始终与引擎一致；显示坐标按本地角色旋转 180°，让己方始终在下方。
  function perspectiveKey() { return role === "p2" ? "p2" : "p1"; }

  function visualIndex(index, size) {
    return boardPerspective === "p2" ? size - 1 - index : index;
  }

  function resetBoard() {
    boardKind = null;
    boardPerspective = "p1";
    stoneEls = {};
    pieceEls = {};
    hintSig = "";
    decorSig = "";
    hitPlayable = null;
    var root = $("#board-container");
    if (root) { root.innerHTML = ""; root.dataset.kind = ""; }
  }

  function buildGomokuBoard() {
    boardPerspective = perspectiveKey();
    var PAD = 30, SIZE = 15, span = 540, cell = span / (SIZE - 1);
    var parts = [];
    parts.push('<svg viewBox="0 0 600 600" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="五子棋棋盘（' + (boardPerspective === "p2" ? "白棋视角" : "黑棋视角") + '）">');
    parts.push('<defs>' +
      '<linearGradient id="wood" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f0d9a8"/><stop offset=".55" stop-color="#e6c68d"/><stop offset="1" stop-color="#d9b477"/></linearGradient>' +
      '<radialGradient id="bStone" cx="34%" cy="28%"><stop stop-color="#5d5b58"/><stop offset=".65" stop-color="#2b2927"/><stop offset="1" stop-color="#0d0d0c"/></radialGradient>' +
      '<radialGradient id="wStone" cx="34%" cy="28%"><stop stop-color="#ffffff"/><stop offset=".7" stop-color="#f2efe7"/><stop offset="1" stop-color="#cdc6b8"/></radialGradient>' +
      '<filter id="stoneShadow" x="-40%" y="-40%" width="180%" height="180%"><feDropShadow dx="1.5" dy="2.5" stdDeviation="2" flood-color="#4a3215" flood-opacity=".45"/></filter>' +
      '</defs>');
    parts.push('<rect x="12" y="12" width="576" height="576" rx="14" fill="url(#wood)"/>');
    parts.push('<rect x="12.5" y="12.5" width="575" height="575" rx="14" fill="none" stroke="#b98f54" stroke-opacity=".55"/>');

    var i, x, y;
    for (i = 0; i < SIZE; i++) {
      x = PAD + i * cell;
      parts.push('<line x1="' + x.toFixed(2) + '" y1="' + PAD + '" x2="' + x.toFixed(2) + '" y2="' + (PAD + span) + '" stroke="#7b5a30" stroke-width="1.15" opacity=".85"/>');
      y = PAD + i * cell;
      parts.push('<line x1="' + PAD + '" y1="' + y.toFixed(2) + '" x2="' + (PAD + span) + '" y2="' + y.toFixed(2) + '" stroke="#7b5a30" stroke-width="1.15" opacity=".85"/>');
    }
    parts.push('<rect x="' + PAD + '" y="' + PAD + '" width="' + span + '" height="' + span + '" fill="none" stroke="#6d4d28" stroke-width="2.2"/>');
    [[3, 3], [3, 11], [11, 3], [11, 11], [7, 7]].forEach(function (p) {
      parts.push('<circle cx="' + (PAD + p[1] * cell).toFixed(2) + '" cy="' + (PAD + p[0] * cell).toFixed(2) + '" r="4" fill="#6d4d28" opacity=".8"/>');
    });

    parts.push('<g id="stones-layer"></g>');
    parts.push('<g id="decor-layer"></g>');
    parts.push('<g id="ghost-layer"></g>');
    for (var rr = 0; rr < SIZE; rr++) {
      for (var cc = 0; cc < SIZE; cc++) {
        var vr = visualIndex(rr, SIZE), vc = visualIndex(cc, SIZE);
        parts.push('<circle class="intersection" data-r="' + rr + '" data-c="' + cc + '" cx="' + (PAD + vc * cell).toFixed(2) + '" cy="' + (PAD + vr * cell).toFixed(2) + '" r="18"/>');
      }
    }
    parts.push('</svg>');

    var root = $("#board-container");
    root.innerHTML = parts.join("");
    root.dataset.kind = "gomoku";
    root.dataset.perspective = boardPerspective;
    boardKind = "gomoku";
    stoneEls = {};
    pieceEls = {};
    hintSig = "";
    decorSig = "";
    hitPlayable = null;
  }

  function renderGomoku(st) {
    var root = $("#board-container");
    if (boardKind !== "gomoku" || boardPerspective !== perspectiveKey() || !$("#stones-layer", root)) buildGomokuBoard();
    var PAD = 30, SIZE = 15, cell = 540 / (SIZE - 1);
    var layer = $("#stones-layer", root);

    // 逐格 diff：只有新增的棋子才带落子动画，已存在的棋子保持不动
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        var v = st.board[r][c];
        var key = r + "_" + c;
        var vr = visualIndex(r, SIZE), vc = visualIndex(c, SIZE);
        var el = stoneEls[key];
        if (v) {
          if (!el) {
            el = document.createElementNS(SVGNS, "circle");
            el.setAttribute("class", "stone");
            el.setAttribute("cx", (PAD + vc * cell).toFixed(2));
            el.setAttribute("cy", (PAD + vr * cell).toFixed(2));
            el.setAttribute("r", "15.6");
            el.setAttribute("filter", "url(#stoneShadow)");
            layer.appendChild(el);
            stoneEls[key] = el;
          }
          var fill = v === 1 ? "url(#bStone)" : "url(#wStone)";
          if (el.getAttribute("fill") !== fill) el.setAttribute("fill", fill);
        } else if (el) {
          if (el.parentNode) el.parentNode.removeChild(el);
          delete stoneEls[key];
        }
      }
    }

    // 最后一手标记：签名不变则不重建，避免聊天等无关变化触发重绘
    var lm = st.lastMove;
    var lmOk = !!lm && st.board[lm.r] && st.board[lm.r][lm.c];
    var sig = lmOk ? lm.r + "_" + lm.c + "_" + st.board[lm.r][lm.c] : "";
    if (sig !== decorSig) {
      decorSig = sig;
      $("#decor-layer", root).innerHTML = lmOk
        ? '<circle class="last-marker" cx="' + (PAD + visualIndex(lm.c, SIZE) * cell).toFixed(2) + '" cy="' + (PAD + visualIndex(lm.r, SIZE) * cell).toFixed(2) + '" r="7" fill="none" stroke="' +
          (st.board[lm.r][lm.c] === 1 ? "#d9a86a" : "#a84134") + '" stroke-width="2"/>'
        : "";
    }

    var canPlay = role !== "spectator" && st.status === "playing" && st.turn === (role === "p1" ? 1 : 2);
    if (canPlay !== hitPlayable) {
      hitPlayable = canPlay;
      $$(".intersection", root).forEach(function (n) { n.classList.toggle("clickable", canPlay); });
    }
  }

  function drawGhost(r, c) {
    var layer = $("#ghost-layer", $("#board-container"));
    if (!layer) return;
    var PAD = 30, cell = 540 / 14;
    var fill = role === "p1" ? "#2b2927" : "#f2efe7";
    var vr = visualIndex(r, 15), vc = visualIndex(c, 15);
    layer.innerHTML = '<circle cx="' + (PAD + vc * cell).toFixed(2) + '" cy="' + (PAD + vr * cell).toFixed(2) + '" r="15" fill="' + fill + '" opacity=".42" pointer-events="none"/>';
  }

  function buildXiangqiBoard() {
    boardPerspective = perspectiveKey();
    var MX = 48, MY = 50, CELL = 58;
    var x = function (c) { return MX + c * CELL; };
    var y = function (r) { return MY + r * CELL; };
    var p = [];
    p.push('<svg viewBox="0 0 560 620" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="中国象棋棋盘（' + (boardPerspective === "p2" ? "黑方视角" : "红方视角") + '）">');
    p.push('<defs>' +
      '<linearGradient id="xwood" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f1dcb2"/><stop offset=".55" stop-color="#e6c891"/><stop offset="1" stop-color="#d7ae70"/></linearGradient>' +
      '<linearGradient id="disc" x1="0" y1="0" x2="0.8" y2="1"><stop stop-color="#fff5de"/><stop offset="1" stop-color="#e8d2a6"/></linearGradient>' +
      '<filter id="discShadow" x="-40%" y="-40%" width="180%" height="180%"><feDropShadow dx="1" dy="2" stdDeviation="1.8" flood-color="#5b3a18" flood-opacity=".38"/></filter>' +
      '</defs>');
    p.push('<rect x="18" y="18" width="524" height="584" rx="14" fill="url(#xwood)"/>');
    p.push('<rect x="18.5" y="18.5" width="523" height="583" rx="14" fill="none" stroke="#b78b50" stroke-opacity=".6"/>');

    var i;
    for (i = 0; i < 10; i++) {
      p.push('<line x1="' + x(0) + '" y1="' + y(i) + '" x2="' + x(8) + '" y2="' + y(i) + '" stroke="#7c5730" stroke-width="1.15" opacity=".9"/>');
    }
    for (i = 0; i < 9; i++) {
      if (i === 0 || i === 8) {
        p.push('<line x1="' + x(i) + '" y1="' + y(0) + '" x2="' + x(i) + '" y2="' + y(9) + '" stroke="#7c5730" stroke-width="1.15" opacity=".9"/>');
      } else {
        p.push('<line x1="' + x(i) + '" y1="' + y(0) + '" x2="' + x(i) + '" y2="' + y(4) + '" stroke="#7c5730" stroke-width="1.15" opacity=".9"/>');
        p.push('<line x1="' + x(i) + '" y1="' + y(5) + '" x2="' + x(i) + '" y2="' + y(9) + '" stroke="#7c5730" stroke-width="1.15" opacity=".9"/>');
      }
    }
    p.push('<rect x="' + MX + '" y="' + MY + '" width="' + (8 * CELL) + '" height="' + (9 * CELL) + '" fill="none" stroke="#6d4a27" stroke-width="2"/>');
    [[0, 2], [7, 9]].forEach(function (q) {
      p.push('<path d="M' + x(3) + ' ' + y(q[0]) + 'L' + x(5) + ' ' + y(q[1]) + ' M' + x(5) + ' ' + y(q[0]) + 'L' + x(3) + ' ' + y(q[1]) + '" stroke="#7c5730" stroke-width="1.15" opacity=".9" fill="none"/>');
    });
    var riverLeft = boardPerspective === "p2" ? "漢界" : "楚河";
    var riverRight = boardPerspective === "p2" ? "楚河" : "漢界";
    p.push('<text x="' + x(2) + '" y="' + (y(4) + 37) + '" text-anchor="middle" font-size="24" font-family="KaiTi,STKaiti,serif" fill="#a47b44" opacity=".8" letter-spacing="10">' + riverLeft + '</text>');
    p.push('<text x="' + x(6) + '" y="' + (y(4) + 37) + '" text-anchor="middle" font-size="24" font-family="KaiTi,STKaiti,serif" fill="#a47b44" opacity=".8" letter-spacing="10">' + riverRight + '</text>');

    p.push('<g id="hint-layer"></g>');
    p.push('<g id="pieces-layer"></g>');
    p.push('<g id="decor-layer"></g>');
    for (var rr = 0; rr < 10; rr++) {
      for (var cc = 0; cc < 9; cc++) {
        var vr = visualIndex(rr, 10), vc = visualIndex(cc, 9);
        p.push('<circle class="intersection x-hit" data-r="' + rr + '" data-c="' + cc + '" cx="' + x(vc) + '" cy="' + y(vr) + '" r="27"/>');
      }
    }
    p.push('</svg>');

    var root = $("#board-container");
    root.innerHTML = p.join("");
    root.dataset.kind = "xiangqi";
    root.dataset.perspective = boardPerspective;
    boardKind = "xiangqi";
    stoneEls = {};
    pieceEls = {};
    hintSig = "";
    decorSig = "";
    hitPlayable = null;
  }

  function renderXiangqi(st) {
    var root = $("#board-container");
    if (boardKind !== "xiangqi" || boardPerspective !== perspectiveKey() || !$("#pieces-layer", root)) buildXiangqiBoard();
    var MX = 48, MY = 50, CELL = 58;
    var layer = $("#pieces-layer", root);

    // 逐格 diff：只有变化的格子才重建棋子节点
    for (var r = 0; r < 10; r++) {
      for (var c = 0; c < 9; c++) {
        var piece = st.board[r][c];
        var key = r + "_" + c;
        var vr = visualIndex(r, 10), vc = visualIndex(c, 9);
        var el = pieceEls[key];
        var sig = piece ? piece.side + piece.type : "";
        if (el && el.dataset.sig !== sig) {
          if (el.parentNode) el.parentNode.removeChild(el);
          delete pieceEls[key];
          el = null;
        }
        if (piece && !el) {
          el = document.createElementNS(SVGNS, "g");
          el.setAttribute("class", "piece");
          el.dataset.sig = sig;
          var cx = MX + vc * CELL, cy = MY + vr * CELL;
          el.innerHTML =
            '<circle cx="' + cx + '" cy="' + cy + '" r="25" fill="url(#disc)" stroke="#a97638" stroke-width="1.6" filter="url(#discShadow)"/>' +
            '<circle cx="' + cx + '" cy="' + cy + '" r="21" fill="none" stroke="#c9a46b" stroke-width="1"/>' +
            '<text x="' + cx + '" y="' + (cy + 9) + '" text-anchor="middle" font-size="27" font-weight="700" font-family="KaiTi,STKaiti,STSong,serif" fill="' +
            (piece.side === Xiangqi.RED ? "#b23c2c" : "#2c2a28") + '">' + Xiangqi.NAMES[piece.side][piece.type] + '</text>';
          layer.appendChild(el);
          pieceEls[key] = el;
        }
      }
    }

    var side = Xiangqi.roleSide(role);
    var canPlay = role !== "spectator" && st.status === "playing" && st.turn === side;
    var selPiece = selected && st.board[selected.r] && st.board[selected.r][selected.c];
    var selOk = !!selPiece && selPiece.side === side;
    var moves = (canPlay && selOk) ? Xiangqi.movesFrom(st.board, side, selected.r, selected.c) : [];

    var hSig = JSON.stringify(moves);
    if (hSig !== hintSig) {
      hintSig = hSig;
      var h = "";
      moves.forEach(function (m) {
        var px = MX + visualIndex(m.tc, 9) * CELL, py = MY + visualIndex(m.tr, 10) * CELL;
        if (!st.board[m.tr][m.tc]) {
          h += '<circle class="legal-dot" cx="' + px + '" cy="' + py + '" r="8" fill="#4e8062" opacity=".55"/>';
        } else {
          h += '<circle class="legal-dot" cx="' + px + '" cy="' + py + '" r="28" fill="none" stroke="#b23c2c" stroke-width="2.6" opacity=".8"/>';
        }
      });
      $("#hint-layer", root).innerHTML = h;
    }

    var lm = st.lastMove;
    var lmOk = !!lm && st.board[lm.tr] && st.board[lm.tr][lm.tc];
    var dSig = JSON.stringify([selOk ? [selected.r, selected.c] : null, lmOk ? [lm.tr, lm.tc] : null]);
    if (dSig !== decorSig) {
      decorSig = dSig;
      var d = "";
      if (lmOk) {
        d += '<circle class="last-marker" cx="' + (MX + visualIndex(lm.tc, 9) * CELL) + '" cy="' + (MY + visualIndex(lm.tr, 10) * CELL) + '" r="30" fill="none" stroke="#bd924b" stroke-width="2.4" stroke-dasharray="5 4"/>';
      }
      if (selOk) {
        d += '<circle cx="' + (MX + visualIndex(selected.c, 9) * CELL) + '" cy="' + (MY + visualIndex(selected.r, 10) * CELL) + '" r="30" fill="none" stroke="#d4a447" stroke-width="3.2" opacity=".95"/>';
      }
      $("#decor-layer", root).innerHTML = d;
    }

    if (canPlay !== hitPlayable) {
      hitPlayable = canPlay;
      $$(".intersection", root).forEach(function (n) { n.classList.toggle("clickable", canPlay); });
    }
  }

  /* ---------------- 落子 ---------------- */

  function handleCellClick(r, c) {
    if (!currentState || !currentCode) return;
    if (role === "spectator") { toast("观战模式下不能落子"); return; }
    if (currentState.status !== "playing") { toast("本局尚未开始或已结束"); return; }

    if (currentState.game === "gomoku") {
      if (currentState.turn !== (role === "p1" ? 1 : 2)) { toast("还没轮到你落子"); return; }
      if (currentState.board[r][c] !== 0) { toast("这里已经有棋子了"); return; }
      doGomokuMove(r, c);
      return;
    }

    var side = Xiangqi.roleSide(role);
    if (currentState.turn !== side) { toast("还没轮到你走棋"); return; }
    var piece = currentState.board[r][c];

    // 再次点击已选中的棋子可以取消选择
    if (selected && selected.r === r && selected.c === c) {
      selected = null;
      renderRoom();
      return;
    }

    if (selected) {
      var move = Xiangqi.movesFrom(currentState.board, side, selected.r, selected.c).find(function (m) {
        return m.tr === r && m.tc === c;
      });
      if (move) {
        selected = null;
        doXiangqiMove(move);
        return;
      }
    }
    if (piece && piece.side === side) {
      selected = { r: r, c: c };
    } else {
      selected = null;
    }
    renderRoom();
  }

  function doGomokuMove(r, c) {
    var applied = false;
    mutate(function (st) {
      var mine = myRoleIn(st);
      if (!mine || st.game !== "gomoku") return false;
      applied = Gomoku.applyMove(st, r, c, mine);
      if (!applied) return false;
      var label = Gomoku.colorName(Gomoku.roleColor(mine)) + " · " + gomokuCoord(c, r);
      st.history = (st.history || []).concat([{ by: mine, text: label }]);
      if (st.history.length > MAX_HISTORY) st.history = st.history.slice(-MAX_HISTORY);
      return true;
    }).then(function () {
      if (!applied) toast("这一步走不了", true);
      else renderRoom();
    }).catch(function (e) { toast(e.message || "落子失败", true); });
  }

  function doXiangqiMove(move) {
    var applied = false;
    mutate(function (st) {
      var mine = myRoleIn(st);
      if (!mine || st.game !== "xiangqi") return false;
      var mover = st.board[move.fr][move.fc];
      if (!mover) return false;
      var side = mover.side;
      applied = Xiangqi.applyMove(st, move, mine);
      if (!applied) return false;
      var label = Xiangqi.sideName(side) + " " + Xiangqi.pieceName(mover) + " " +
        xiangqiCoord(move.fc, move.fr) + "→" + xiangqiCoord(move.tc, move.tr);
      st.history = (st.history || []).concat([{ by: mine, text: label }]);
      if (st.history.length > MAX_HISTORY) st.history = st.history.slice(-MAX_HISTORY);
      return true;
    }).then(function () {
      if (!applied) toast("这一步不符合规则", true);
      else renderRoom();
    }).catch(function (e) { toast(e.message || "走棋失败", true); });
  }

  function restartGame() {
    if (!currentState || !currentCode) return;
    var mine = myRoleIn(currentState);
    if (!mine) { toast("只有对局双方可以重开", true); return; }
    if (!seatAlive(currentState.players.p1) || !seatAlive(currentState.players.p2)) {
      toast("需要双方都在场才能重开", true);
      return;
    }
    if (currentState.status === "waiting") { toast("对局尚未开始", true); return; }

    var playing = currentState.status === "playing";
    confirmAction(
      playing ? "放弃当前对局？" : "再来一局？",
      playing ? "当前对局尚未结束，重开将丢弃现有棋局。" : "将开始新的一局。",
      "重开"
    ).then(function (ok) {
      if (!ok) return;
      mutate(function (st) {
        if (myRoleIn(st) !== mine) return false;
        if (st.status === "waiting") return false;
        if (!seatAlive(st.players.p1) || !seatAlive(st.players.p2)) return false;
        var fresh = initialState(st.game);
        st.board = fresh.board;
        st.turn = fresh.turn;
        st.status = "playing";
        st.winner = null;
        st.endReason = null;
        st.lastMove = null;
        st.moveCount = 0;
        st.history = [];
        st.chat = (st.chat || []).concat([{ by: "sys", text: "新的一局开始，请落子。", at: Date.now() }]);
        return true;
      }).then(function () {
        selected = null;
        renderRoom();
        toast("已开始新的一局");
      }).catch(function (e) { toast(e.message || "重开失败", true); });
    });
  }

  function resignGame() {
    if (!currentState || !currentCode) return;
    var mine = myRoleIn(currentState);
    if (!mine) { toast("只有对局双方可以认输", true); return; }
    if (currentState.status !== "playing") { toast("当前没有进行中的对局", true); return; }

    confirmAction("确认认输？", "认输后本局立即结束，对方获胜。", "认输").then(function (ok) {
      if (!ok) return;
      mutate(function (st) {
        if (myRoleIn(st) !== mine) return false;
        if (st.status !== "playing") return false;
        st.status = "finished";
        st.winner = st.game === "xiangqi"
          ? (mine === "p1" ? Xiangqi.BLACK : Xiangqi.RED)
          : (mine === "p1" ? 2 : 1);
        st.endReason = "resign";
        var who = st.players[mine] && st.players[mine].name ? st.players[mine].name : "一方";
        st.chat = (st.chat || []).concat([{ by: "sys", text: who + "认输，对局结束。", at: Date.now() }]);
        return true;
      }).then(function () { renderRoom(); })
        .catch(function (e) { toast(e.message || "操作失败", true); });
    });
  }

  function sendChat(e) {
    e.preventDefault();
    var input = $("#chat-input");
    var text = input.value.trim().slice(0, 80);
    if (!text) return;
    mutate(function (st) {
      st.chat = (st.chat || []).concat([{
        by: myRoleIn(st) || "spectator",
        name: nickname,
        text: text,
        at: Date.now()
      }]);
      if (st.chat.length > MAX_CHAT) st.chat = st.chat.slice(-MAX_CHAT);
      return true;
    }).then(function () { input.value = ""; renderRoom(); })
      .catch(function () { toast("发送失败，请重试", true); });
  }

  /* ---------------- 事件 ---------------- */

  function bindEvents() {
    $("#brand-link").addEventListener("click", function (e) { e.preventDefault(); showHome(true); });
    $("#hero-start").addEventListener("click", function () {
      document.querySelector(".games-section").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    $$(".game-card").forEach(function (card) {
      card.addEventListener("click", function () {
        requireName(function () { createRoom(card.dataset.game); });
      });
    });
    function joinFromInput() {
      var code = $("#hero-room-input").value.trim().toUpperCase();
      if (!code) { toast("请输入房间号", true); return; }
      requireName(function () { openRoom(code, true); });
    }
    $("#hero-join").addEventListener("click", joinFromInput);
    $("#hero-room-input").addEventListener("keydown", function (e) { if (e.key === "Enter") joinFromInput(); });

    $("#name-form").addEventListener("submit", submitName);
    $("#nickname-chip").addEventListener("click", openRename);

    $("#help-btn").addEventListener("click", function () { $("#help-modal").hidden = false; });
    $("#help-close").addEventListener("click", function () { $("#help-modal").hidden = true; });
    $("#help-ok").addEventListener("click", function () { $("#help-modal").hidden = true; });
    $("#help-modal").addEventListener("click", function (e) { if (e.target.id === "help-modal") $("#help-modal").hidden = true; });

    $("#back-home").addEventListener("click", function () { showHome(true); });
    $("#room-code").addEventListener("click", function () { copyText(currentCode || "", "房间号已复制"); });
    $("#share-btn").addEventListener("click", shareRoom);
    $("#sound-btn").addEventListener("click", function () {
      if (!window.ChessSound) return;
      var on = window.ChessSound.toggle();
      updateSoundButton();
      toast(on ? "音效已开启" : "音效已关闭");
    });
    $("#restart-btn").addEventListener("click", restartGame);
    $("#resign-btn").addEventListener("click", resignGame);
    $("#chat-form").addEventListener("submit", sendChat);

    $("#board-overlay").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-act]");
      if (!btn) return;
      var act = btn.dataset.act;
      if (act === "share") shareRoom();
      if (act === "restart") restartGame();
      if (act === "home") showHome(true);
    });

    var board = $("#board-container");
    board.addEventListener("click", function (e) {
      var hit = e.target.closest("[data-r][data-c]");
      if (!hit) return;
      handleCellClick(parseInt(hit.dataset.r, 10), parseInt(hit.dataset.c, 10));
    });
    board.addEventListener("mouseover", function (e) {
      if (!currentState || currentState.game !== "gomoku") return;
      var hit = e.target.closest(".intersection.clickable");
      if (hit) drawGhost(parseInt(hit.dataset.r, 10), parseInt(hit.dataset.c, 10));
    });
    board.addEventListener("mouseleave", function () {
      var layer = $("#ghost-layer", board);
      if (layer) layer.innerHTML = "";
    });

    window.addEventListener("popstate", function () {
      var code = new URLSearchParams(location.search).get("room");
      if (code && /^[A-Za-z0-9]{6}$/.test(code)) {
        if (nickname) openRoom(code.toUpperCase(), false);
        else requireName(function () { openRoom(code.toUpperCase(), false); });
      } else {
        showHome(false);
      }
    });
  }

  function shareRoom() {
    if (!currentCode) return;
    var url = roomUrl(currentCode);
    var title = "来和我下一局" + gameName(currentState ? currentState.game : "gomoku");
    if (navigator.share) {
      navigator.share({ title: title, text: "点开链接加入棋局，房间号 " + currentCode, url: url })
        .catch(function (err) {
          // 用户主动取消分享不算失败，不应再提示「已复制」
          if (err && err.name === "AbortError") return;
          copyText(url, "链接已复制，发给朋友吧");
        });
      return;
    }
    copyText(url, "链接已复制，发给朋友吧");
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    playerId = sget(KEY_PID);
    if (!playerId) {
      playerId = genId();
      sset(KEY_PID, playerId);
    }
    nickname = sget(KEY_NICK) || "";
    updateNickChip();
    updateSoundButton();
    bindEvents();

    var code = new URLSearchParams(location.search).get("room");
    if (code && /^[A-Za-z0-9]{6}$/.test(code)) {
      requireName(function () { openRoom(code.toUpperCase(), false); });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
