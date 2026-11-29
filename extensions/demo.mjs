import {FixedStepClock} from '../src/core/index.mjs';

export const board = document.querySelector('main');
export const canvas = board.querySelector('canvas');
export const ctx = canvas.getContext('2d');
export const status = board.querySelector('#status');
export const listen = (id, handler, event = 'click') => document.getElementById(id).addEventListener(event, handler);

export function focusBoard() {
  canvas.focus({preventScroll: true});
}

export function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen()?.catch(() => {});
  else board.requestFullscreen?.()?.catch(() => {});
}

export function point(event) {
  const rect = canvas.getBoundingClientRect();
  return [(event.clientX - rect.left) * canvas.width / rect.width,
    (event.clientY - rect.top) * canvas.height / rect.height];
}

export function text(value, x, y, color = '#1c3630', size = 19) {
  ctx.font = `600 ${size}px system-ui`;
  ctx.fillStyle = color;
  ctx.fillText(value, x, y);
}

export function installClock(step, render, active) {
  let clock = new FixedStepClock(60);
  let last;
  function advance(ms) {
    if (active() && Number.isFinite(ms) && ms >= 0) {
      clock.advance(Math.min(ms, 1000) / 1000, () => { if (active()) step(); });
    }
    render();
  }
  window.advanceTime = advance;
  function frame(now) {
    if (last !== undefined) advance(Math.min(now - last, 100));
    last = now;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return () => { clock = new FixedStepClock(60); last = undefined; };
}
