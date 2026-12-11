/*
 * 规则引擎测试（无依赖，直接用 Node 运行）
 *   node tests/engine.test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

global.window = global;
const ROOT = path.join(__dirname, '..');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js/gomoku.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js/xiangqi.js'), 'utf8'));

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name); }
}

/* ---------------- 五子棋 ---------------- */

let g = Gomoku.createState();
g.status = 'playing';
ok(Gomoku.applyMove(g, 7, 7, 'p1'), 'gomoku 黑棋先手可落子');
ok(g.turn === 2, 'gomoku 落子后轮到白棋');
ok(!Gomoku.applyMove(g, 7, 7, 'p2'), 'gomoku 已有棋子的格子被拒绝');
ok(Gomoku.applyMove(g, 8, 7, 'p2'), 'gomoku 白棋可落子');

let g2 = Gomoku.createState();
g2.status = 'playing';
[[7, 3], [8, 4], [7, 4], [8, 5], [7, 5], [8, 6], [7, 6], [8, 7], [7, 7]].forEach((m, i) => {
  Gomoku.applyMove(g2, m[0], m[1], i % 2 === 0 ? 'p1' : 'p2');
});
ok(g2.status === 'finished' && g2.winner === 1, 'gomoku 斜向五连判胜');
ok(g2.endReason === 'win', 'gomoku 胜利时 endReason=win');

// 满盘无五连必须判和，否则对局死锁
let gd = Gomoku.createState();
gd.status = 'playing';
for (let r = 0; r < 15; r++) {
  for (let c = 0; c < 15; c++) {
    const color = ((r * 2 + c) % 5 < 2) ? 1 : 2;
    gd.turn = color;
    if (!Gomoku.applyMove(gd, r, c, color === 1 ? 'p1' : 'p2')) {
      throw new Error('构造满盘局面失败 @' + r + ',' + c);
    }
  }
}
ok(gd.moveCount === 225, 'gomoku 满盘共 225 手');
ok(gd.status === 'finished' && gd.winner === null, 'gomoku 满盘无五连判和');
ok(gd.endReason === 'draw', 'gomoku 和棋时 endReason=draw');

// 入参校验
let g3 = Gomoku.createState();
g3.status = 'playing';
ok(!Gomoku.applyMove(g3, 1.5, 3, 'p1'), 'gomoku 拒绝非整数坐标');
ok(!Gomoku.applyMove(g3, NaN, 3, 'p1'), 'gomoku 拒绝 NaN 坐标');
ok(!Gomoku.applyMove(g3, '7', '0', 'p1'), 'gomoku 拒绝字符串坐标');
ok(!Gomoku.applyMove(g3, 7, 7, 'spectator'), 'gomoku 拒绝非法 role');
ok(!Gomoku.applyMove(g3, 7, 7, undefined), 'gomoku 拒绝 undefined role');
ok(g3.board[7][7] === 0, 'gomoku 非法入参不改动棋盘');

// 字符串坐标不得绕过判胜
let g4 = Gomoku.createState();
g4.status = 'playing';
g4.turn = 1;
for (let c = 1; c <= 4; c++) g4.board[7][c] = 1;
ok(!Gomoku.applyMove(g4, '7', '0', 'p1') && g4.status === 'playing', 'gomoku 字符串坐标无法绕过判胜');

// cloneState 互不影响
let g5 = Gomoku.createState();
g5.status = 'playing';
const g5copy = Gomoku.cloneState(g5);
Gomoku.applyMove(g5, 7, 7, 'p1');
ok(g5copy.board[7][7] === 0, 'gomoku cloneState 互不影响');

/* ---------------- 中国象棋 ---------------- */

let x = Xiangqi.createState();
x.status = 'playing';
ok(x.board[0][4].type === 'K' && x.board[9][4].type === 'K', 'xiangqi 双方将帅就位');
ok(Xiangqi.legalMoves(x.board, Xiangqi.RED).length === 44, 'xiangqi 开局合法着法数 = 44');
ok(!Xiangqi.isLegalMove(x.board, Xiangqi.RED, 0, 1, 2, 2), 'xiangqi 不能选对方棋子');

// 马腿阻挡
let b = Xiangqi.cloneBoard(x.board);
b[8][1] = { side: Xiangqi.RED, type: 'P' };
ok(!Xiangqi.isLegalMove(b, Xiangqi.RED, 9, 1, 7, 0), 'xiangqi 蹩马腿生效');

// 象不过河
ok(!Xiangqi.isLegalMove(x.board, Xiangqi.RED, 9, 2, 5, 6), 'xiangqi 象不能过河');

// 炮架
let c = Xiangqi.cloneBoard(x.board);
c[5][1] = { side: Xiangqi.BLACK, type: 'R' };
c[3][1] = { side: Xiangqi.BLACK, type: 'N' };
ok(Xiangqi.isLegalMove(c, Xiangqi.RED, 7, 1, 3, 1), 'xiangqi 炮隔一子吃子');
c[4][1] = { side: Xiangqi.RED, type: 'P' };
ok(!Xiangqi.isLegalMove(c, Xiangqi.RED, 7, 1, 3, 1), 'xiangqi 炮隔两子不能吃');

// 送将过滤
let d = Xiangqi.cloneBoard(x.board);
d[8][4] = { side: Xiangqi.BLACK, type: 'R' };
ok(Xiangqi.inCheck(d, Xiangqi.RED), 'xiangqi 被将军时 inCheck 为真');
ok(!Xiangqi.isLegalMove(d, Xiangqi.RED, 9, 4, 9, 3), 'xiangqi 不能无视将军走子');

// 飞将
let e = Xiangqi.cloneBoard(x.board);
for (let r = 1; r < 9; r++) e[r][4] = null;
ok(Xiangqi.isLegalMove(e, Xiangqi.RED, 9, 4, 0, 4), 'xiangqi 飞将成立');

// 黑将被攻击
let f = Xiangqi.cloneBoard(x.board);
f[0][0] = { side: Xiangqi.RED, type: 'R' };
f[0][8] = { side: Xiangqi.RED, type: 'R' };
f[1][4] = { side: Xiangqi.RED, type: 'R' };
ok(Xiangqi.inCheck(f, Xiangqi.BLACK), 'xiangqi 黑将被将军');

// 入参校验
let x2 = Xiangqi.createState();
x2.status = 'playing';
ok(!Xiangqi.applyMove(x2, { fr: 9, fc: 1, tr: 7, tc: 2 }, 'spectator'), 'xiangqi 拒绝非法 role');
ok(!Xiangqi.applyMove(x2, { fr: 9.5, fc: 1, tr: 7, tc: 2 }, 'p1'), 'xiangqi 拒绝非整数坐标');
ok(!Xiangqi.applyMove(x2, null, 'p1'), 'xiangqi 拒绝空着法对象');
ok(x2.moveCount === 0, 'xiangqi 非法入参不改动状态');

// 将杀：红车 (2,8)→(1,8) 封锁，黑将无路可走且被将军
let mate = Xiangqi.createState();
mate.status = 'playing';
mate.board = mate.board.map(r => r.map(() => null));
mate.board[0][4] = { side: Xiangqi.BLACK, type: 'K' };
mate.board[0][8] = { side: Xiangqi.RED, type: 'R' };
mate.board[2][8] = { side: Xiangqi.RED, type: 'R' };
mate.board[9][3] = { side: Xiangqi.RED, type: 'K' };
ok(Xiangqi.applyMove(mate, { fr: 2, fc: 8, tr: 1, tc: 8 }, 'p1'), 'xiangqi 将杀前的着法合法');
ok(mate.status === 'finished' && mate.winner === Xiangqi.RED, 'xiangqi 无合法着法判负');
ok(mate.endReason === 'checkmate', 'xiangqi 被将军无解时 endReason=checkmate');

// 困毙：黑将未被将军但无路可走
let stale = Xiangqi.createState();
stale.status = 'playing';
stale.board = stale.board.map(r => r.map(() => null));
stale.board[0][3] = { side: Xiangqi.BLACK, type: 'K' };
stale.board[0][5] = { side: Xiangqi.RED, type: 'P' };
stale.board[2][8] = { side: Xiangqi.RED, type: 'R' };
stale.board[9][4] = { side: Xiangqi.RED, type: 'K' };
ok(Xiangqi.applyMove(stale, { fr: 2, fc: 8, tr: 1, tc: 8 }, 'p1'), 'xiangqi 困毙前的着法合法');
ok(stale.status === 'finished' && stale.winner === Xiangqi.RED, 'xiangqi 困毙判负');
ok(stale.endReason === 'stalemate', 'xiangqi 未被将军无解时 endReason=stalemate');

// cloneState 互不影响
let x3 = Xiangqi.createState();
x3.status = 'playing';
const x3copy = Xiangqi.cloneState(x3);
Xiangqi.applyMove(x3, { fr: 7, fc: 1, tr: 7, tc: 4 }, 'p1');
ok(x3copy.board[7][1] !== null, 'xiangqi cloneState 互不影响');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
