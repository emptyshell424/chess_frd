(function () {
  var SIZE = 15;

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
      lastMove: null,
      moveCount: 0
    };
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
    if (state.status !== "playing") return false;
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return false;
    if (state.board[r][c] !== 0) return false;
    var color = role === "p1" ? 1 : 2;
    if (state.turn !== color) return false;

    state.board[r][c] = color;
    state.lastMove = { r: r, c: c };
    state.moveCount++;
    if (checkWin(state.board, r, c, color)) {
      state.status = "finished";
      state.winner = color;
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
    applyMove: applyMove,
    colorName: colorName,
    roleColor: roleColor
  };
})();
