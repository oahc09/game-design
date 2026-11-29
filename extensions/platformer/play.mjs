import {isChallenge, scene, showScene} from '../scenes.mjs';
import {getArchetype} from '../index.mjs';
import {canvas, ctx, status, listen, text, focusBoard, fullscreen, installClock} from '../demo.mjs';

const pkg = getArchetype('platformer');
const spec = pkg.exampleSpec({
  player_start: [1, 0],
  platforms: isChallenge ? [[0, 0, 4, 0.6], [5.25, -0.4, 3.5, 0.6], [10.25, -0.8, 3.75, 0.6]]
    : [[0, 0, 4, 0.6], [5, 0, 4, 0.6], [10, 0, 4, 0.6]],
});
const game = new pkg.Runtime(spec);
const keys = new Set();
const touches = new Map();
const target = 12.5;
const targetY = spec.content.extensions.platformer.platforms.at(-1)[1];
const scale = 48;
const x = value => 43 + value * scale;
const y = value => 198 + value * scale;
let jump, checkpoint, active, won, restores, lastEvents, message;

function render() {
  const s = game.state;
  const checkpointX = x(s.checkpoint.x);
  const checkpointY = y(s.checkpoint.y);
  ctx.fillStyle = '#dcecf8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#c6e2ef';
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.ellipse(35 + i * 187, 53 + i % 2 * 40, 55, 16, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const [left, top, width, height] of s.platforms) {
    ctx.fillStyle = '#3b6b58';
    ctx.fillRect(x(left), y(top), scale * width, scale * height);
    ctx.fillStyle = '#6d9c70';
    ctx.fillRect(x(left), y(top), scale * width, 6);
  }
  ctx.fillStyle = '#3d6abb';
  ctx.fillRect(checkpointX - 2, checkpointY - 27, 4, 27);
  ctx.fillRect(checkpointX, checkpointY - 27, 20, 11);
  ctx.fillStyle = '#a64c23';
  ctx.fillRect(x(target), y(targetY) - 58, 4, 58);
  ctx.fillRect(x(target) + 4, y(targetY) - 58, 32, 18);
  ctx.fillStyle = '#4851a0';
  const {radius, height} = s.capsule;
  ctx.beginPath();
  ctx.roundRect(x(s.player.x - radius), y(s.player.y - height), radius * 2 * scale, height * scale, radius * scale);
  ctx.fill();
  text(`恢复 ${restores} 次`, 16, 27);
  const line = won ? '已抵达终点 · R 重开' : message || '先移动或跳跃，地面可设检查点';
  if (status.textContent !== line) status.textContent = line;
}

function step() {
  const held = key => keys.has(key) || [...touches.values()].includes(key);
  const move = Number(held('ArrowRight')) - Number(held('ArrowLeft'));
  const result = game.step({action: {move, jump, checkpoint}, tick: game.state.tick});
  checkpoint = jump = false;
  lastEvents = result.events;
  for (const event of lastEvents) {
    if (event.type === 'CHECKPOINT') {
      if (event.recovered) { restores++; message = '已回到检查点'; }
      else message = '检查点已设置';
    }
  }
  const {x: feetX, y: feetY} = game.state.player;
  if (game.state.grounded && feetY === targetY && feetX >= target && feetX < 14.3) won = true;
}
const resetClock = installClock(step, render, () => active && !won);

function restart() {
  game.reset({seed: 11});
  keys.clear();
  touches.clear();
  active = won = jump = checkpoint = false;
  restores = 0;
  lastEvents = [];
  message = '';
  resetClock();
  focusBoard();
  render();
}

canvas.addEventListener('keydown', event => {
  const key = event.key.toLowerCase();
  if (!['arrowleft', 'arrowright', ' ', 'c', 'r', 'f'].includes(key)) return;
  event.preventDefault();
  if (key === 'r' && !event.repeat) { restart(); return; }
  if (key === 'f' && !event.repeat) { fullscreen(); return; }
  if (event.repeat) return;
  if (key === 'arrowleft' || key === 'arrowright') keys.add(event.key);
  else if (key === ' ') jump = true;
  else if (key === 'c') checkpoint = true;
  active = true;
});
window.addEventListener('keyup', event => keys.delete(event.key));
window.addEventListener('blur', () => { keys.clear(); touches.clear(); active = false; });
canvas.addEventListener('blur', () => keys.clear());
for (const [id, key] of [['left','ArrowLeft'],['right','ArrowRight']]) {
  const button = document.getElementById(id);
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    button.setPointerCapture(event.pointerId);
    touches.set(event.pointerId, key);
    active = true;
  });
  button.addEventListener('lostpointercapture', event => touches.delete(event.pointerId));
}
listen('jump', () => { jump = active = true; focusBoard(); });
listen('checkpoint', () => { checkpoint = active = true; focusBoard(); });
listen('restart', restart);
window.render_game_to_text = () => JSON.stringify({
  scene, tick: game.state.tick, player: game.state.player, velocity: game.state.velocity, capsule: game.state.capsule,
  grounded: game.state.grounded, checkpoint: game.state.checkpoint, restores, won, lastEvents,
  coordinates: 'y down; position at capsule feet; flag at x=12.5',
});
showScene('阶梯跳跃挑战');
restart();
