import {isChallenge, scene, showScene} from '../scenes.mjs';
import {getArchetype} from '../index.mjs';
import {board, canvas, ctx, status, listen, text, focusBoard, fullscreen} from '../demo.mjs';

const pkg = getArchetype('card_game');
const game = new pkg.Runtime(pkg.exampleSpec(isChallenge ? {mana: 2} : {}));
const hand = document.getElementById('hand');
const reveal = document.getElementById('reveal');
const draw = document.getElementById('draw');
const pass = document.getElementById('pass');
const names = {'Strike': '斩击', 'Guard': '守势', 'Heavy Strike': '重击', 'Focus': '专注'};
let covered, message;
const player = seat => `玩家 ${seat + 1}`;
const view = () => {
  const pub = game.observe();
  return covered || pub.terminal ? pub : game.observe(game.state, {seat: pub.active_player});
};

function renderBoard(pub) {
  ctx.fillStyle = '#dce9e2';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const seat of [0, 1]) {
    const x = seat === 0 ? 24 : 391;
    const current = pub.active_player === seat;
    ctx.fillStyle = current ? '#2f6353' : '#f3f8ef';
    ctx.beginPath();
    ctx.roundRect(x, 22, 345, 144, 14);
    ctx.fill();
    const ink = current ? '#f5fbf2' : '#1c3630';
    text(player(seat) + (current && !pub.terminal ? ' · 行动中' : ''), x + 18, 58, ink, 27);
    text(`生命 ${pub.health[seat]}`, x + 18, 104, ink, 31);
    const zones = pub.zones[seat];
    text(`牌库 ${zones.deck_count}   手牌 ${zones.hand_count}   弃牌 ${zones.discard_count}`, x + 18, 139, ink, 19);
  }
}

function render() {
  const pub = view();
  renderBoard(pub);
  status.textContent = pub.terminal ? `${player(pub.active_player)}获胜`
    : covered ? `请交给${player(pub.active_player)}，再查看手牌`
    : message || `${player(pub.active_player)} · 法力 ${pub.mana}`;
  reveal.hidden = !covered || Boolean(pub.terminal);
  draw.hidden = pass.hidden = covered || Boolean(pub.terminal);
  draw.disabled = !pub.zones[pub.active_player].deck_count;
  hand.replaceChildren();
  for (const [slot, card] of (pub.own_hand ?? []).entries()) {
    const button = document.createElement('button');
    const info = document.createElement('small');
    button.type = 'button';
    button.textContent = names[card.name] ?? card.name;
    info.textContent = `法力 ${card.cost} · ${card.damage ? `伤害 ${card.damage}` : '记录护盾'}`;
    button.append(info);
    button.disabled = card.cost > pub.mana;
    button.addEventListener('click', () => perform({type: 'play', slot}));
    hand.append(button);
  }
}

function perform(action) {
  const before = game.observe();
  if (covered || before.terminal) return;
  const result = game.step({action, tick: before.tick});
  message = result.accepted ? '' : '这一步无法执行';
  if (result.accepted && action.type === 'pass') covered = true;
  render();
  if (covered) reveal.focus({preventScroll: true});
  else if (result.terminal || action.type === 'play') focusBoard();
}

function restart() {
  game.reset({seed: isChallenge ? 29 : 11});
  covered = true;
  message = '';
  render();
  reveal.focus({preventScroll: true});
}
listen('reveal', () => {
  covered = false;
  render();
  (hand.querySelector('button:enabled') ?? pass).focus({preventScroll: true});
});
listen('draw', () => perform({type: 'draw'}));
listen('pass', () => perform({type: 'pass'}));
listen('restart', restart);
board.addEventListener('keydown', event => {
  if (event.repeat) return;
  if (event.key.toLowerCase() === 'r') restart();
  if (event.key.toLowerCase() === 'f') fullscreen();
});
window.advanceTime = () => renderBoard(game.observe());
window.render_game_to_text = () => JSON.stringify({...view(), scene, covered, status: status.textContent});
showScene('低法力挑战');
restart();
