(function () {
  var SIZE = 15;

  function isInt(n) {
    return typeof n === "number" && isFinite(n) && Math.floor(n) === n;
  }

  function isRole(role) {
    return role === "p1" || role === "p2";
  }

  function createBoard() {
    var b = [];
    for (var r = 0; r < SIZE; r++) {
      b.push(new Array(SIZE).fill(0));
    }
    return b;
  }

  function createState() {
    return {
      board: createBoard(),
      turn: 1,
      status: "waiting",
      winner: null,
      endReason: null,
      lastMove: null,
      moveCount: 0
    };
  }

  function cloneState(state) {
    return JSON.parse(JSON.stringify(state));
  }

  function checkWin(board, r, c, color) {
    var dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    for (var i = 0; i < dirs.length; i++) {
      var dr = dirs[i][0], dc = dirs[i][1];
      var count = 1;
      var s, nr, nc;
      for (s = 1; s < 5; s++) {
        nr = r + dr * s; nc = c + dc * s;
        if (nr < 0 || nr >= SIZE || nc < 0 || nc >= SIZE || board[nr][nc] !== color) break;
        count++;
      }
      for (s = 1; s < 5; s++) {
        nr = r - dr * s; nc = c - dc * s;
        if (nr < 0 || nr >= SIZE || nc < 0 || nc >= SIZE || board[nr][nc] !== color) break;
        count++;
      }
      if (count >= 5) return true;
    }
    return false;
  }

  function applyMove(state, r, c, role) {
    if (!state || !Array.isArray(state.board)) return false;
    if (state.status !== "playing") return false;
    if (!isRole(role)) return false;
    if (!isInt(r) || !isInt(c)) return false;
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return false;
    if (state.board[r][c] !== 0) return false;
    var color = role === "p1" ? 1 : 2;
    if (state.turn !== color) return false;

    state.board[r][c] = color;
    state.lastMove = { r: r, c: c };
    state.moveCount = (state.moveCount || 0) + 1;

    if (checkWin(state.board, r, c, color)) {
      state.status = "finished";
      state.winner = color;
      state.endReason = "win";
    } else if (state.moveCount >= SIZE * SIZE) {
      // 棋盘落满且无人五连，判和
      state.status = "finished";
      state.winner = null;
      state.endReason = "draw";
    } else {
      state.turn = color === 1 ? 2 : 1;
    }
    return true;
  }

  function colorName(color) {
    return color === 1 ? "黑棋" : "白棋";
  }

  function roleColor(role) {
    return role === "p1" ? 1 : 2;
  }

  window.Gomoku = {
    SIZE: SIZE,
    createState: createState,
    cloneState: cloneState,
    applyMove: applyMove,
    colorName: colorName,
    roleColor: roleColor
  };
})();
