(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var KEY_PID = "yiyou_player_id";
  var KEY_NICK = "yiyou_nickname";

  var playerId = "";
  var nickname = "";
  var currentCode = null;
  var currentState = null;
  var role = "spectator";
  var selected = null;
  var pollTimer = null;
  var polling = false;
  var pendingNameAction = null;
  var renameMode = false;
  var toastTimer = null;

  /* ---------------- 工具 ---------------- */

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
      out += chars[(buf[i] || Math.floor(Math.random() * chars.length)) % chars.length];
    }
    return out;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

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

  /* ---------------- 视图与身份 ---------------- */

  function showHome(push) {
    stopPoll();
    currentCode = null;
    currentState = null;
    selected = null;
    role = "spectator";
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
    var val = $("#name-input").value.trim();
    if (!val) return;
    var wasRename = renameMode;
    nickname = val;
    localStorage.setItem(KEY_NICK, nickname);
    updateNickChip();
    $("#name-modal").hidden = true;
    renameMode = false;
    var act = pendingNameAction;
    pendingNameAction = null;

    if (wasRename && currentState && currentCode) {
      mutate(function (st) {
        if (st.players && st.players[role] && st.players[role].id === playerId) {
          st.players[role].name = nickname;
          return true;
        }
        return false;
      }).catch(function () {});
    }
    if (act) act();
  }

  /* ---------------- 数据库 ---------------- */

  function fetchRoom() {
    return cloud.database.from("rooms").select("*").eq("code", currentCode).maybeSingle()
      .then(function (res) {
        if (res.error) throw res.error;
        if (res.data && res.data.state && !res.data.state.game) res.data.state.game = res.data.game;
        return res.data;
      });
  }

  function initialState(game) {
    var base = game === "xiangqi" ? Xiangqi.createState() : Gomoku.createState();
    return {
      game: game,
      board: base.board,
      turn: base.turn,
      status: "waiting",
      winner: null,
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

  // 乐观并发更新：失败自动重试，避免两人同时落子互相覆盖
  function mutate(fn) {
    var attempt, i;
    var run = function () {
      return fetchRoom().then(function (res) {
        if (!res || !res.state) throw new Error("房间不存在或已被清理");
        var next = JSON.parse(JSON.stringify(res.state));
        if (!next.game) next.game = res.game;
        var changed = fn(next, res);
        if (changed === false) return next;
        next.version = (res.version || 0) + 1;
        next.updatedAt = new Date().toISOString();
        return cloud.database.from("rooms")
          .update({ state: next, version: next.version, updated_at: next.updatedAt })
          .eq("code", currentCode)
          .eq("version", res.version)
          .select()
          .then(function (upd) {
            if (upd.error) throw upd.error;
            if (upd.data && upd.data.length) {
              currentState = next;
              return next;
            }
            if (attempt >= 5) throw new Error("房间繁忙，请稍后重试");
            return sleep(120 + attempt * 90).then(function () { attempt++; return run(); });
          });
      });
    };
    attempt = 0;
    return run();
  }

  function roleInState(st) {
    if (!st || !st.players) return "spectator";
    if (st.players.p1 && st.players.p1.id === playerId) return "p1";
    if (st.players.p2 && st.players.p2.id === playerId) return "p2";
    if (!st.players.p1) return "p1";
    if (!st.players.p2) return "p2";
    return "spectator";
  }

  function createRoom(game) {
    if (!checkCloud()) return;
    var tries = 0;
    function attempt() {
      var code = genCode();
      var st = initialState(game);
      st.players.p1 = { id: playerId, name: nickname };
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
    currentCode = code;
    selected = null;
    role = "spectator";
    $("#room-code").textContent = code;
    $("#home-view").hidden = true;
    $("#room-view").hidden = false;
    $("#status-text").textContent = "正在连接房间…";
    if (push) history.pushState({ code: code }, "", appUrl(code));

    fetchRoom().then(function (res) {
      if (!res || !res.state) {
        toast("没找到这个房间，检查一下房间号？", true);
        showHome(true);
        return null;
      }
      currentState = res.state;
      $("#room-game-name").textContent = gameName(currentState.game);
      return syncMySeat();
    }).then(function (ok) {
      if (!ok) return;
      renderRoom();
      startPoll();
    }).catch(function (e) {
      console.error("open room failed", e && e.message);
      toast("连接房间失败，请刷新重试", true);
    });
  }

  function syncMySeat() {
    var myRole = roleInState(currentState);
    var chain = Promise.resolve(currentState);
    if (myRole !== "spectator" && !currentState.players[myRole]) {
      chain = mutate(function (st) {
        if (st.players[myRole]) return false;
        st.players[myRole] = { id: playerId, name: nickname };
        return true;
      });
    }
    return chain.then(function (st) {
      currentState = st;
      if (st.status === "waiting" && st.players.p1 && st.players.p2) {
        return mutate(function (s) {
          if (s.status !== "waiting") return false;
          s.status = "playing";
          s.chat = (s.chat || []).concat([{ by: "sys", text: "对局开始，执先手方请落子。", at: Date.now() }]);
          return true;
        });
      }
      return currentState;
    }).then(function (st) {
      currentState = st;
      return true;
    });
  }

  function startPoll() {
    stopPoll();
    pollTimer = setInterval(poll, 900);
    poll();
  }

  function stopPoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  function poll() {
    if (!currentCode || polling) return;
    polling = true;
    fetchRoom().then(function (res) {
      if (!res || !res.state) {
        setSync(false);
        return;
      }
      var changed = !currentState ||
        res.version !== currentState.version ||
        JSON.stringify(res.state) !== JSON.stringify(currentState);
      if (changed) {
        currentState = res.state;
        renderRoom();
      }
      setSync(true);
    }).catch(function () { setSync(false); })
      .then(function () { polling = false; });
  }

  function setSync(ok) {
    var el = $("#sync-badge");
    el.textContent = ok ? "已同步" : "连接中断";
    el.className = "badge badge-sync" + (ok ? "" : " error");
  }

  /* ---------------- 渲染 ---------------- */

  function renderRoom() {
    if (!currentState) return;
    var st = currentState;
    var game = st.game;
    role = roleInState(st);
    var isPlayer = role !== "spectator";

    // 座位
    var p1 = st.players && st.players.p1;
    var p2 = st.players && st.players.p2;
    var labels = game === "xiangqi"
      ? { p1: "红方 · 先手", p2: "黑方" }
      : { p1: "黑棋 · 先手", p2: "白棋" };

    setSeat("#seat-p1", p1, labels.p1, game === "xiangqi" ? "red" : "dark", st, "p1", role);
    setSeat("#seat-p2", p2, labels.p2, game === "xiangqi" ? "dark" : "light", st, "p2", role);

    $("#spectator-badge").hidden = isPlayer;
    $("#room-controls").hidden = !isPlayer;
    $("#resign-btn").hidden = !isPlayer || st.status !== "playing";

    // 状态与回合
    var turnLabel = "";
    if (st.status === "waiting") {
      turnLabel = "等待对手加入";
      $("#status-text").textContent = p1 && p2 ? "即将开始…" : "把房间链接发给朋友，对方打开即可入座。";
    } else if (st.status === "finished") {
      var winnerKey = game === "xiangqi"
        ? (st.winner === Xiangqi.RED ? "p1" : "p2")
        : (st.winner === 1 ? "p1" : "p2");
      turnLabel = "对局结束 · " + labels[winnerKey] + "获胜";
      $("#status-text").textContent = "本局共 " + (st.moveCount || 0) + " 手。可以再来一局。";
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

    // 棋盘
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

    avatar.className = "avatar avatar-" + avatarKind;
    avatar.textContent = player && player.name ? player.name.slice(0, 1) : "?";
    nameEl.textContent = player ? player.name : "等待加入";
    labelEl.textContent = label;
    el.classList.toggle("me", seatKey === myRole);
    var active = false;
    if (st.status === "playing") {
      active = st.game === "xiangqi"
        ? (st.turn === Xiangqi.RED ? seatKey === "p1" : seatKey === "p2")
        : (st.turn === 1 ? seatKey === "p1" : seatKey === "p2");
    }
    el.classList.toggle("is-turn", active);
    dot.hidden = !active;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (m) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m];
    });
  }

  function renderOverlay(st, isPlayer) {
    var ov = $("#board-overlay");
    var html = "";
    if (st.status === "waiting") {
      html = '<div class="overlay-card"><div class="overlay-seal">待</div>' +
        '<h3>等待对手入座</h3>' +
        '<p>房间号 <strong>' + escapeHtml(currentCode) + '</strong><br>把链接发给朋友，对方点开就能开局。</p>' +
        '<button class="btn btn-primary btn-sm" data-act="share">复制邀请链接</button></div>';
    } else if (st.status === "finished") {
      var game = st.game;
      var winnerKey = game === "xiangqi"
        ? (st.winner === Xiangqi.RED ? "p1" : "p2")
        : (st.winner === 1 ? "p1" : "p2");
      var label = game === "xiangqi" ? (winnerKey === "p1" ? "红方" : "黑方") : (winnerKey === "p1" ? "黑棋" : "白棋");
      html = '<div class="overlay-card"><div class="overlay-seal">胜</div>' +
        '<h3>' + label + '获胜</h3>' +
        '<p>共 ' + (st.moveCount || 0) + ' 手 · 好棋！</p>' +
        (isPlayer ? '<button class="btn btn-primary btn-sm" data-act="restart">再来一局</button>' : '') +
        '<button class="btn btn-outline btn-sm" data-act="home">返回大厅</button></div>';
    }
    ov.innerHTML = html;
    ov.hidden = !html;
  }

  function renderMoves(st) {
    var list = $("#move-list");
    list.innerHTML = "";
    var history = st.history || [];
    $("#move-count").textContent = history.length + " 手";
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
    list.scrollTop = list.scrollHeight;
  }

  function renderChat(st) {
    var list = $("#chat-list");
    list.innerHTML = "";
    var chat = st.chat || [];
    $("#chat-count").textContent = chat.length + " 条";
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
    list.scrollTop = list.scrollHeight;
  }

  /* ---------------- 棋盘绘制：五子棋 ---------------- */

  function renderGomoku(st) {
    var PAD = 30, SIZE = 15, span = 540, cell = span / (SIZE - 1);
    var parts = [];
    parts.push('<svg viewBox="0 0 600 600" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="五子棋棋盘">');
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

    var canPlay = role !== "spectator" && st.status === "playing" &&
      (st.game === "gomoku" ? (st.turn === (role === "p1" ? 1 : 2)) : false);
    var myColor = role === "p1" ? 1 : 2;
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        var v = st.board[r][c];
        if (v) {
          var cx = (PAD + c * cell).toFixed(2), cy = (PAD + r * cell).toFixed(2);
          parts.push('<circle class="stone" cx="' + cx + '" cy="' + cy + '" r="15.6" fill="url(#bStone)" filter="url(#stoneShadow)"/>'.replace("bStone", v === 1 ? "bStone" : "wStone"));
          if (st.lastMove && st.lastMove.r === r && st.lastMove.c === c) {
            parts.push('<circle class="last-marker" cx="' + cx + '" cy="' + cy + '" r="7" fill="none" stroke="' + (v === 1 ? "#d9a86a" : "#a84134") + '" stroke-width="2"/>');
          }
        }
      }
    }

    parts.push('<g id="ghost-layer"></g>');
    for (var rr = 0; rr < SIZE; rr++) {
      for (var cc = 0; cc < SIZE; cc++) {
        parts.push('<circle class="intersection' + (canPlay ? ' clickable' : '') + '" data-r="' + rr + '" data-c="' + cc + '" cx="' + (PAD + cc * cell).toFixed(2) + '" cy="' + (PAD + rr * cell).toFixed(2) + '" r="18"/>');
      }
    }
    parts.push('</svg>');
    $("#board-container").innerHTML = parts.join("");
  }

  function drawGhost(r, c) {
    var layer = $("#ghost-layer", $("#board-container"));
    if (!layer) return;
    var PAD = 30, cell = 540 / 14;
    var fill = role === "p1" ? "#2b2927" : "#f2efe7";
    layer.innerHTML = '<circle cx="' + (PAD + c * cell).toFixed(2) + '" cy="' + (PAD + r * cell).toFixed(2) + '" r="15" fill="' + fill + '" opacity=".42" pointer-events="none"/>';
  }

  /* ---------------- 棋盘绘制：中国象棋 ---------------- */

  function renderXiangqi(st) {
    var MX = 48, MY = 50, CELL = 58;
    var x = function (c) { return MX + c * CELL; };
    var y = function (r) { return MY + r * CELL; };
    var p = [];
    p.push('<svg viewBox="0 0 560 620" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="中国象棋棋盘">');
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
    [[0, 4], [7, 11]].forEach(function (q) {
      p.push('<path d="M' + x(3) + ' ' + y(q[0]) + 'L' + x(5) + ' ' + y(q[1]) + ' M' + x(5) + ' ' + y(q[0]) + 'L' + x(3) + ' ' + y(q[1]) + '" stroke="#7c5730" stroke-width="1.15" opacity=".9"/>');
    });
    p.push('<text x="' + x(2) + '" y="' + (y(4) + 37) + '" text-anchor="middle" font-size="24" font-family="KaiTi,STKaiti,serif" fill="#a47b44" opacity=".8" letter-spacing="10">楚河</text>');
    p.push('<text x="' + x(6) + '" y="' + (y(4) + 37) + '" text-anchor="middle" font-size="24" font-family="KaiTi,STKaiti,serif" fill="#a47b44" opacity=".8" letter-spacing="10">漢界</text>');

    var canPlay = role !== "spectator" && st.status === "playing" &&
      st.turn === Xiangqi.roleSide(role);
    var side = Xiangqi.roleSide(role);

    // 合法落点提示
    if (canPlay && selected) {
      Xiangqi.movesFrom(st.board, side, selected.r, selected.c).forEach(function (m) {
        if (!st.board[m.tr][m.tc]) {
          p.push('<circle class="legal-dot" cx="' + x(m.tc) + '" cy="' + y(m.tr) + '" r="8" fill="#4e8062" opacity=".55"/>');
        } else {
          p.push('<circle class="legal-dot" cx="' + x(m.tc) + '" cy="' + y(m.tr) + '" r="28" fill="none" stroke="#b23c2c" stroke-width="2.6" opacity=".8"/>');
        }
      });
    }

    // 棋子
    for (var r = 0; r < 10; r++) {
      for (var c = 0; c < 9; c++) {
        var piece = st.board[r][c];
        if (!piece) continue;
        var isSel = selected && selected.r === r && selected.c === c;
        var isLast = st.lastMove && st.lastMove.tr === r && st.lastMove.tc === c;
        if (isLast) {
          p.push('<circle class="last-marker" cx="' + x(c) + '" cy="' + y(r) + '" r="30" fill="none" stroke="#bd924b" stroke-width="2.4" stroke-dasharray="5 4"/>');
        }
        if (isSel) {
          p.push('<circle cx="' + x(c) + '" cy="' + y(r) + '" r="30" fill="none" stroke="#d4a447" stroke-width="3.2" opacity=".95"/>');
        }
        p.push('<circle cx="' + x(c) + '" cy="' + y(r) + '" r="25" fill="url(#disc)" stroke="#a97638" stroke-width="1.6" filter="url(#discShadow)"/>');
        p.push('<circle cx="' + x(c) + '" cy="' + y(r) + '" r="21" fill="none" stroke="#c9a46b" stroke-width="1"/>');
        var color = piece.side === Xiangqi.RED ? "#b23c2c" : "#2c2a28";
        p.push('<text x="' + x(c) + '" y="' + (y(r) + 9) + '" text-anchor="middle" font-size="27" font-weight="700" font-family="KaiTi,STKaiti,STSong,serif" fill="' + color + '">' + Xiangqi.NAMES[piece.side][piece.type] + '</text>');
      }
    }

    // 命中层
    for (var rr = 0; rr < 10; rr++) {
      for (var cc = 0; cc < 9; cc++) {
        p.push('<circle class="intersection x-hit' + (canPlay ? ' clickable' : '') + '" data-r="' + rr + '" data-c="' + cc + '" cx="' + x(cc) + '" cy="' + y(rr) + '" r="27"/>');
      }
    }
    p.push('</svg>');
    $("#board-container").innerHTML = p.join("");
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
    if (selected) {
      var move = Xiangqi.movesFrom(currentState.board, side, selected.r, selected.c).find(function (m) {
        return m.tr === r && m.tc === c;
      });
      if (move) {
        doXiangqiMove(move);
        selected = null;
        return;
      }
    }
    if (piece && piece.side === side) {
      selected = { r: r, c: c };
      renderRoom();
    } else {
      selected = null;
      renderRoom();
    }
  }

  function doGomokuMove(r, c) {
    var applied = false;
    var label = "";
    mutate(function (st) {
      applied = Gomoku.applyMove(st, r, c, role);
      if (!applied) return false;
      label = Gomoku.colorName(Gomoku.roleColor(role)) + " · " + gomokuCoord(c, r);
      st.history = (st.history || []).concat([{ by: role, text: label }]);
      return true;
    }).then(function () {
      if (!applied) toast("这一步走不了", true);
      else renderRoom();
    }).catch(function (e) { toast(e.message || "落子失败", true); });
  }

  function doXiangqiMove(move) {
    var applied = false;
    var label = "";
    mutate(function (st) {
      var mover = st.board[move.fr][move.fc];
      if (!mover) return false;
      var side = mover.side;
      applied = Xiangqi.applyMove(st, move, role);
      if (!applied) return false;
      label = Xiangqi.sideName(side) + " " + Xiangqi.pieceName(mover) + " " +
        xiangqiCoord(move.fc, move.fr) + "→" + xiangqiCoord(move.tc, move.tr);
      st.history = (st.history || []).concat([{ by: role, text: label }]);
      return true;
    }).then(function () {
      if (!applied) toast("这一步不符合规则", true);
      else renderRoom();
    }).catch(function (e) { toast(e.message || "走棋失败", true); });
  }

  function restartGame() {
    if (!currentState) return;
    mutate(function (st) {
      var fresh = initialState(st.game);
      st.board = fresh.board;
      st.turn = fresh.turn;
      st.status = "playing";
      st.winner = null;
      st.lastMove = null;
      st.moveCount = 0;
      st.history = [];
      st.chat = (st.chat || []).concat([{ by: "sys", text: "新的一局开始，请落子。", at: Date.now() }]);
      return true;
    }).then(function () { selected = null; renderRoom(); toast("已开始新的一局"); })
      .catch(function (e) { toast(e.message || "重开失败", true); });
  }

  function resignGame() {
    if (!currentState) return;
    mutate(function (st) {
      if (st.status !== "playing") return false;
      st.status = "finished";
      st.winner = st.game === "xiangqi"
        ? (role === "p1" ? Xiangqi.BLACK : Xiangqi.RED)
        : (role === "p1" ? 2 : 1);
      st.chat = (st.chat || []).concat([{ by: "sys", text: (st.players[role] ? st.players[role].name : "一方") + "认输，对局结束。", at: Date.now() }]);
      return true;
    }).then(function () { renderRoom(); })
      .catch(function (e) { toast(e.message || "操作失败", true); });
  }

  function sendChat(e) {
    e.preventDefault();
    var input = $("#chat-input");
    var text = input.value.trim();
    if (!text) return;
    mutate(function (st) {
      st.chat = (st.chat || []).concat([{ by: role, name: nickname, text: text, at: Date.now() }]);
      if (st.chat.length > 60) st.chat = st.chat.slice(-60);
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
        .catch(function () { copyText(url, "链接已复制，发给朋友吧"); });
      return;
    }
    copyText(url, "链接已复制，发给朋友吧");
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    playerId = localStorage.getItem(KEY_PID) || genId();
    localStorage.setItem(KEY_PID, playerId);
    nickname = localStorage.getItem(KEY_NICK) || "";
    updateNickChip();
    bindEvents();

    var code = new URLSearchParams(location.search).get("room");
    if (code && /^[A-Za-z0-9]{6}$/.test(code)) {
      requireName(function () { openRoom(code.toUpperCase(), false); });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
