import {isChallenge, scene, showScene} from '../scenes.mjs';
import {getArchetype} from '../index.mjs';
import {canvas, ctx, status, listen, point, text, focusBoard, fullscreen, installClock} from '../demo.mjs';

const pkg = getArchetype('tower_defense');
const game = new pkg.Runtime(pkg.exampleSpec({
  width: 8, height: 4, path: isChallenge ? [[0, 1], [4, 1], [4, 2], [7, 2]] : [[0, 1], [7, 1]],
  starting_gold: 10, lives: isChallenge ? 1 : 2,
  tower: {cost: 5, range: 2, damage: 2, cooldown_ticks: 35},
  waves: isChallenge ? [
    {at: 30, count: 2, interval: 40, hp: 2, ticks_per_cell: 24, reward: 3},
    {at: 145, count: 2, interval: 45, hp: 4, ticks_per_cell: 28, reward: 4},
    {at: 285, count: 2, interval: 55, hp: 6, ticks_per_cell: 24, reward: 5},
  ] : [
    {at: 30, count: 2, interval: 35, hp: 2, ticks_per_cell: 24, reward: 3},
    {at: 160, count: 2, interval: 45, hp: 4, ticks_per_cell: 28, reward: 4},
  ],
}));
const start = document.getElementById('start');
const labels = {PATH_BLOCKED: '不能占用路线', OCCUPIED: '这里已有塔',
  INSUFFICIENT_GOLD: '金币不足', INVALID_CELL: '请选择棋盘内的格子', TERMINAL: '本局已结束'};
const tile = 78, left = 68, top = 26;
const pos = ([x, y]) => [left + tile * x, top + tile * y];
const equal = (a, b) => a[0] === b[0] && a[1] === b[1];
let running, queued, cursor, message;

function render() {
  const s = game.state;
  const path = s.route;
  ctx.fillStyle = '#d6e7dd';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
    const [dx, dy] = pos([x, y]);
    const road = path.some(cell => equal(cell, [x, y]));
    ctx.fillStyle = road ? '#d2aa75' : (x + y) % 2 ? '#b7d4bf' : '#c6dfca';
    ctx.fillRect(dx + 1, dy + 1, tile - 2, tile - 2);
  }
  for (const [cell, label] of [[path[0], '入口'], [path.at(-1), '基地']]) {
    const [x, y] = pos(cell);
    text(label, x + 15, y + 48, '#49311a', 21);
  }
  for (const tower of s.towers) {
    const [x, y] = pos(tower.cell);
    ctx.fillStyle = '#314b68';
    ctx.fillRect(x + 20, y + 22, 38, 38);
    text('塔', x + 27, y + 49, '#fff');
  }
  for (const enemy of s.enemies) {
    const [x, y] = pos(path[enemy.progress]);
    ctx.fillStyle = '#a94042';
    ctx.beginPath();
    ctx.arc(x + tile / 2, y + tile / 2, 18, 0, 2 * Math.PI);
    ctx.fill();
    text(String(enemy.hp), x + 34, y + 46, '#fff');
  }
  if (cursor) {
    const [x, y] = pos(cursor);
    ctx.lineWidth = 3;
    ctx.strokeStyle = game.previewPlacement(cursor).allowed ? '#265840' : '#825241';
    ctx.strokeRect(x + 3, y + 3, tile - 6, tile - 6);
  }
  start.disabled = running || Boolean(s.terminal);
  const counters = `金币 ${s.gold} · 基地 ${s.lives} · 敌人 ${s.enemies.length + s.schedule.length - s.nextSpawn}`;
  const line = (s.terminal ? (s.terminal.status === 'WIN' ? '防守成功' : '基地失守') : message || (running ? '防守中' : '准备阶段')) + ' · ' + counters;
  if (status.textContent !== line) status.textContent = line;
}

function execute(action) {
  const result = game.step({action, tick: game.state.tick});
  if (!result.accepted) message = labels[result.diagnostics.code] ?? '无法放置';
}
function step() {
  const cell = queued;
  queued = null;
  if (cell) execute({command: 'place', cell});
  else execute('NOOP');
}
function place(cell) {
  cursor = cell;
  const preview = game.previewPlacement(cell);
  message = preview.allowed ? '' : labels[preview.reason];
  if (preview.allowed) {
    if (running) queued = cell;
    else execute({command: 'place', cell});
  }
  render();
}
const resetClock = installClock(step, render, () => running && !game.state.terminal);

function restart() {
  game.reset({seed: 11});
  running = false;
  queued = null;
  cursor = [0, 0];
  message = '';
  resetClock();
  focusBoard();
  render();
}
function launch() {
  if (!game.state.terminal && !running) {
    running = true;
    message = '';
    focusBoard();
    render();
  }
}
canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  const [x, y] = point(event);
  const cell = [Math.floor((x - left) / tile), Math.floor((y - top) / tile)];
  if (cell[0] < 0 || cell[0] >= game.state.width || cell[1] < 0 || cell[1] >= game.state.height) return;
  focusBoard();
  place(cell);
});
canvas.addEventListener('keydown', event => {
  const key = event.key.toLowerCase();
  const directions = {arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1]};
  if (!Object.hasOwn(directions, key) && !['enter', ' ', 'r', 'f'].includes(key)) return;
  event.preventDefault();
  if (event.repeat) return;
  if (key === 'r') { restart(); return; }
  if (key === 'f') { fullscreen(); return; }
  if (key === ' ') { launch(); return; }
  if (key === 'enter') { place(cursor); return; }
  const [dx, dy] = directions[key];
  cursor = [Math.max(0, Math.min(game.state.width - 1, cursor[0] + dx)),
    Math.max(0, Math.min(game.state.height - 1, cursor[1] + dy))];
  render();
});
listen('restart', restart);
listen('start', launch);
window.render_game_to_text = () => JSON.stringify({
  ...game.observe(), scene, cursor, running: running && !game.state.terminal, status: status.textContent,
});
showScene('弯道三波挑战');
restart();
