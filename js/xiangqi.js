(function () {
  var ROWS = 10, COLS = 9;
  var RED = "red", BLACK = "black";

  var NAMES = {
    red:   { K: "帥", A: "仕", B: "相", N: "傌", R: "俥", C: "炮", P: "兵" },
    black: { K: "將", A: "士", B: "象", N: "馬", R: "車", C: "砲", P: "卒" }
  };

  function createBoard() {
    var b = [];
    for (var r = 0; r < ROWS; r++) {
      b.push(new Array(COLS).fill(null));
    }
    var back = ["R", "N", "B", "A", "K", "A", "B", "N", "R"];
    for (var c = 0; c < COLS; c++) {
      b[0][c] = { side: BLACK, type: back[c] };
      b[9][c] = { side: RED, type: back[c] };
    }
    b[2][1] = { side: BLACK, type: "C" };
    b[2][7] = { side: BLACK, type: "C" };
    b[7][1] = { side: RED, type: "C" };
    b[7][7] = { side: RED, type: "C" };
    var pawns = [0, 2, 4, 6, 8];
    for (var i = 0; i < pawns.length; i++) {
      b[3][pawns[i]] = { side: BLACK, type: "P" };
      b[6][pawns[i]] = { side: RED, type: "P" };
    }
    return b;
  }

  function cloneBoard(board) {
    return board.map(function (row) {
      return row.map(function (p) { return p ? { side: p.side, type: p.type } : null; });
    });
  }

  function isInt(n) {
    return typeof n === "number" && isFinite(n) && Math.floor(n) === n;
  }

  function isRole(role) {
    return role === "p1" || role === "p2";
  }

  function createState() {
    return {
      board: createBoard(),
      turn: RED,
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

  function inBoard(r, c) {
    return r >= 0 && r < ROWS && c >= 0 && c < COLS;
  }

  function insidePalace(side, r, c) {
    if (c < 3 || c > 5) return false;
    return side === BLACK ? (r >= 0 && r <= 2) : (r >= 7 && r <= 9);
  }

  function pseudoMoves(board, side) {
    var moves = [];
    function add(fr, fc, tr, tc) {
      if (!inBoard(tr, tc)) return;
      var target = board[tr][tc];
      if (!target || target.side !== side) moves.push({ fr: fr, fc: fc, tr: tr, tc: tc });
    }

    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var p = board[r][c];
        if (!p || p.side !== side) continue;
        var dr, dc, nr, nc;

        switch (p.type) {
          case "K":
            var steps = [[1, 0], [-1, 0], [0, 1], [0, -1]];
            for (var s = 0; s < steps.length; s++) {
              if (insidePalace(side, r + steps[s][0], c + steps[s][1])) {
                add(r, c, r + steps[s][0], c + steps[s][1]);
              }
            }
            // 飞将：同列无遮挡时可直取对方将帅
            var dir = side === RED ? -1 : 1;
            nr = r + dir; nc = c;
            while (inBoard(nr, nc)) {
              var q = board[nr][nc];
              if (q) {
                if (q.side !== side && q.type === "K") add(r, c, nr, nc);
                break;
              }
              nr += dir;
            }
            break;

          case "A":
            var diag = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
            for (var a = 0; a < diag.length; a++) {
              if (insidePalace(side, r + diag[a][0], c + diag[a][1])) {
                add(r, c, r + diag[a][0], c + diag[a][1]);
              }
            }
            break;

          case "B":
            var ele = [[2, 2, 1, 1], [2, -2, 1, -1], [-2, 2, -1, 1], [-2, -2, -1, -1]];
            for (var e = 0; e < ele.length; e++) {
              nr = r + ele[e][0]; nc = c + ele[e][1];
              if (!inBoard(nr, nc)) continue;
              if (side === BLACK && nr > 4) continue;
              if (side === RED && nr < 5) continue;
              if (board[r + ele[e][2]][c + ele[e][3]]) continue;
              add(r, c, nr, nc);
            }
            break;

          case "N":
            var horse = [
              [2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0],
              [1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1]
            ];
            for (var h = 0; h < horse.length; h++) {
              var lx = r + horse[h][2], ly = c + horse[h][3];
              if (!inBoard(lx, ly) || board[lx][ly]) continue;
              add(r, c, r + horse[h][0], c + horse[h][1]);
            }
            break;

          case "R":
          case "C":
            var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
            for (var d = 0; d < dirs.length; d++) {
              dr = dirs[d][0]; dc = dirs[d][1];
              nr = r + dr; nc = c + dc;
              var screened = false;
              while (inBoard(nr, nc)) {
                var t = board[nr][nc];
                if (p.type === "R") {
                  if (!t) add(r, c, nr, nc);
                  else { if (t.side !== side) add(r, c, nr, nc); break; }
                } else {
                  if (!screened) {
                    if (!t) add(r, c, nr, nc);
                    else screened = true;
                  } else if (t) {
                    if (t.side !== side) add(r, c, nr, nc);
                    break;
                  }
                }
                nr += dr; nc += dc;
              }
            }
            break;

          case "P":
            var forward = side === RED ? -1 : 1;
            add(r, c, r + forward, c);
            var crossed = side === RED ? r <= 4 : r >= 5;
            if (crossed) {
              add(r, c, r, c - 1);
              add(r, c, r, c + 1);
            }
            break;
        }
      }
    }
    return moves;
  }

  function findGeneral(board, side) {
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var p = board[r][c];
        if (p && p.side === side && p.type === "K") return { r: r, c: c };
      }
    }
    return null;
  }

  function isAttacked(board, r, c, bySide) {
    var moves = pseudoMoves(board, bySide);
    for (var i = 0; i < moves.length; i++) {
      if (moves[i].tr === r && moves[i].tc === c) return true;
    }
    return false;
  }

  function inCheck(board, side) {
    var g = findGeneral(board, side);
    if (!g) return true;
    return isAttacked(board, g.r, g.c, side === RED ? BLACK : RED);
  }

  function applyToBoard(board, m) {
    var b = cloneBoard(board);
    b[m.tr][m.tc] = b[m.fr][m.fc];
    b[m.fr][m.fc] = null;
    return b;
  }

  function legalMoves(board, side) {
    return pseudoMoves(board, side).filter(function (m) {
      return !inCheck(applyToBoard(board, m), side);
    });
  }

  function movesFrom(board, side, fr, fc) {
    return legalMoves(board, side).filter(function (m) {
      return m.fr === fr && m.fc === fc;
    });
  }

  function isLegalMove(board, side, fr, fc, tr, tc) {
    return legalMoves(board, side).some(function (m) {
      return m.fr === fr && m.fc === fc && m.tr === tr && m.tc === tc;
    });
  }

  function applyMove(state, m, role) {
    if (!state || !Array.isArray(state.board) || !m) return false;
    if (state.status !== "playing") return false;
    if (!isRole(role)) return false;
    var side = role === "p1" ? RED : BLACK;
    if (state.turn !== side) return false;
    if (!isInt(m.fr) || !isInt(m.fc) || !isInt(m.tr) || !isInt(m.tc)) return false;
    if (!isLegalMove(state.board, side, m.fr, m.fc, m.tr, m.tc)) return false;

    state.board[m.tr][m.tc] = state.board[m.fr][m.fc];
    state.board[m.fr][m.fc] = null;
    state.lastMove = { fr: m.fr, fc: m.fc, tr: m.tr, tc: m.tc };
    state.moveCount = (state.moveCount || 0) + 1;

    var next = side === RED ? BLACK : RED;
    if (legalMoves(state.board, next).length === 0) {
      state.status = "finished";
      state.winner = side;
      // 被将军且无解为将杀，否则为困毙
      state.endReason = inCheck(state.board, next) ? "checkmate" : "stalemate";
    } else {
      state.turn = next;
    }
    return true;
  }

  function sideName(side) {
    return side === RED ? "红方" : "黑方";
  }

  function pieceName(piece) {
    return piece ? NAMES[piece.side][piece.type] : "";
  }

  function roleSide(role) {
    return role === "p1" ? RED : BLACK;
  }

  window.Xiangqi = {
    ROWS: ROWS,
    COLS: COLS,
    RED: RED,
    BLACK: BLACK,
    NAMES: NAMES,
    createState: createState,
    cloneState: cloneState,
    cloneBoard: cloneBoard,
    legalMoves: legalMoves,
    movesFrom: movesFrom,
    isLegalMove: isLegalMove,
    applyMove: applyMove,
    inCheck: inCheck,
    sideName: sideName,
    pieceName: pieceName,
    roleSide: roleSide
  };
})();
