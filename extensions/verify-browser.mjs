import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';

const restartButton = {name: '重开', exact: true};

const games = [
  {id: 'water-sort', name: '水排序', play: waterSort},
  {id: 'platformer', name: '平台跳跃', play: platformer},
  {id: 'card-game', name: '卡牌对决', play: cardGame},
  {id: 'tower-defense', name: '塔防', play: towerDefense},
];

async function snapshot(page) {
  return page.evaluate(() => JSON.parse(window.render_game_to_text()));
}

// Freeze game time between real key/click inputs. Drive the existing frame hook explicitly.
async function advance(page, ms) {
  await page.evaluate(ms => window.advanceTime(ms), ms);
}

async function canvasPoint(page, x, y) {
  const point = await page.locator('canvas').evaluate((element, {x, y}) => {
    const rect = element.getBoundingClientRect();
    return {x: rect.left + x * rect.width / element.width, y: rect.top + y * rect.height / element.height};
  }, {x, y});
  await page.mouse.click(point.x, point.y);
}

async function waterSort(page, scene, reset) {
  const pour = async (from, to) => {
    for (const tube of [from, to]) await canvasPoint(page, 129 + tube * 154, 150);
  };
  const initial = await snapshot(page);
  await pour(0, 3);
  assert.equal((await snapshot(page)).terminal?.status, 'LOSE', 'water sort dead end');
  await reset();
  const solution = scene === 'challenge'
    ? [[1, 3], [2, 3], [1, 2], [3, 1], [2, 3], [0, 2], [0, 3], [2, 0], [1, 2], [0, 1], [0, 3]]
    : [[1, 3], [0, 1], [2, 3], [2, 0], [2, 3]];
  for (const [from, to] of solution) await pour(from, to);
  const final = await snapshot(page);
  assert.equal(final.terminal?.status, 'WIN');
  assert.equal(final.tubes.flat().sort().join(''), initial.tubes.flat().sort().join(''));
}

async function platformer(page, scene) {
  const middleY = scene === 'challenge' ? -0.4 : 0;
  const goalY = scene === 'challenge' ? -0.8 : 0;
  await page.keyboard.down('ArrowRight');
  await advance(page, 28 * 1000 / 60);
  await page.keyboard.press('Space');
  await advance(page, 36 * 1000 / 60);
  await page.keyboard.up('ArrowRight');
  await advance(page, 300);
  const landed = await snapshot(page);
  assert(landed.grounded && landed.player.y === middleY, 'land on middle platform');

  await page.keyboard.press('c');
  await advance(page, 1000 / 60);
  const checkpoint = (await snapshot(page)).checkpoint;
  assert.deepEqual(checkpoint, landed.player);
  await page.keyboard.down('ArrowRight');
  await advance(page, (scene === 'challenge' ? 34 : 39) * 1000 / 60);
  await page.keyboard.up('ArrowRight');
  await advance(page, 800);
  await advance(page, 600);
  const recovered = await snapshot(page);
  assert.equal(recovered.restores, 1);
  assert.deepEqual(recovered.player, checkpoint);

  await page.keyboard.down('ArrowRight');
  await advance(page, 24 * 1000 / 60);
  await page.keyboard.press('Space');
  await advance(page, 1000);
  await page.keyboard.up('ArrowRight');
  const final = await snapshot(page);
  assert(final.won && final.player.y === goalY, 'reach the final platform');
  assert.match(await page.locator('#status').innerText(), /已抵达终点/);
}

async function cardGame(page) {
  const reveal = page.getByRole('button', {name: '查看手牌', exact: true});
  const draw = page.getByRole('button', {name: '抽牌', exact: true});
  const pass = page.getByRole('button', {name: '结束回合', exact: true});
  await reveal.click();
  const handCount = (await snapshot(page)).own_hand.length;
  await draw.click();
  assert.equal((await snapshot(page)).own_hand.length, handCount + 1);
  await pass.click();
  assert.equal((await snapshot(page)).active_player, 1);
  assert(!Object.hasOwn(await snapshot(page), 'own_hand'), 'hide hand during turn handover');

  // All card selections use the rendered buttons and the current player's visible hand.
  for (let decision = 0; decision < 100; decision++) {
    let game = await snapshot(page);
    if (game.terminal) break;
    if (game.covered) {
      await reveal.click();
      game = await snapshot(page);
    }
    const slot = game.own_hand.findIndex(card => card.damage && card.cost <= game.mana);
    if (slot >= 0) await page.locator('#hand button').nth(slot).click();
    else if (game.zones[game.active_player].deck_count && game.mana > 0) await draw.click();
    else await pass.click();
  }
  const terminal = await snapshot(page);
  assert.equal(terminal.terminal?.status, 'WIN');
  assert.equal(terminal.health[1 - terminal.active_player], 0, 'losing player has zero health');
  assert.equal(await page.locator('#status').innerText(), '玩家 ' + (terminal.active_player + 1) + '获胜');
}

async function towerDefense(page, scene, reset) {
  const finish = async () => {
    await page.getByRole('button', {name: '开始波次', exact: true}).click();
    for (let i = 0; i < 12 && !(await snapshot(page)).terminal; i++) await advance(page, 1000);
    return snapshot(page);
  };
  const lost = await finish();
  assert.equal(lost.terminal?.status, 'LOSE');
  assert.equal(lost.lives, 0);
  await reset();
  const columns = scene === 'challenge' ? [0, 1] : [1, 5];
  for (const column of columns) await canvasPoint(page, 68 + column * 78 + 39, 65);
  assert.equal((await snapshot(page)).towers.length, 2);
  const won = await finish();
  assert.equal(won.terminal?.status, 'WIN');
  assert.equal(won.nextSpawn, scene === 'challenge' ? 6 : 4);
}

const scenes = [['original', '原场景'], ['challenge', '挑战']];
const scenarioUrl = (root, id, scene) =>
  new URL(id + '/play.html' + (scene === 'challenge' ? '?scene=challenge' : ''), root).href;

async function verifyScenario(browser, root, {id, name, play}, scene) {
  const lobby = new URL('index.html', root).href;
  const page = await browser.newPage({viewport: {width: 1000, height: 850}});
  try {
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('response', response => {
      if (response.status() >= 400) errors.push(response.status() + ' ' + response.url());
    });

    const startingTime = new Date('2026-01-01T12:00:00Z');
    await page.clock.install({time: startingTime});
    await page.clock.pauseAt(startingTime.getTime() + 1000);
    await page.goto(lobby);
    const menu = page.getByRole('navigation', {name: '试玩入口'});
    assert.equal(await menu.getByRole('link').count(), 8);
    await menu.getByRole('link', {name: scene === 'original' ? name + '原场景' : new RegExp('^' + name + '挑战')}).click();
    const url = scenarioUrl(root, id, scene);
    await page.waitForURL(url);
    const initial = await snapshot(page);
    assert.equal(initial.scene, scene);
    assert.equal(initial.tick, 0);

    const reset = async () => {
      await page.getByRole('button', restartButton).click();
      assert.deepEqual(await snapshot(page), initial, name + ' ' + scene + ' restart');
      assert.equal(page.url(), url);
    };
    await play(page, scene, reset);
    await reset();

    const selector = page.getByRole('navigation', {name: '场景选择'});
    const other = scene === 'original' ? 'challenge' : 'original';
    await selector.getByRole('link', {name: other === 'original' ? '原场景' : /挑战/}).click();
    await page.waitForURL(scenarioUrl(root, id, other));
    const switched = await snapshot(page);
    assert.equal(switched.scene, other);
    assert.equal(switched.tick, 0);
    await page.getByRole('link', {name: '返回试玩首页'}).click();
    await page.waitForURL(lobby);
    assert.deepEqual(errors, [], name + ': browser errors');
  } finally {
    await page.close();
  }
}

export function unstartedBrowserReport(reason) {
  return {
    passed: 0,
    setup_error: reason,
    results: games.flatMap(game => scenes.map(([scene]) => ({
      game: game.id, scene, status: 'NOT_RUN', duration_ms: null, error: reason,
    }))),
  };
}

export async function verifyBrowser(origin, {signal} = {}) {
  const root = new URL('/extensions/', origin);
  const results = [];
  let browser, setupError;
  const abort = () => { browser?.close().catch(() => {}); };
  try {
    if (!signal?.aborted) {
      try {
        const {chromium} = createRequire(import.meta.url)('playwright');
        browser = await chromium.launch({
          executablePath: process.env.GD_BROWSER_EXECUTABLE || undefined,
          handleSIGINT: !signal, handleSIGTERM: !signal, handleSIGHUP: !signal,
        });
        signal?.addEventListener('abort', abort, {once: true});
        if (signal?.aborted) abort();
      } catch (error) {
        setupError = error.message;
      }
    }
    if (setupError) console.error('浏览器启动失败\n' + setupError);
    for (const game of games) for (const [scene, label] of scenes) {
      const result = {game: game.id, scene, status: 'NOT_RUN', duration_ms: null, error: null};
      if (browser && !signal?.aborted) {
        const start = performance.now();
        try {
          await verifyScenario(browser, root, game, scene);
          result.status = 'PASS';
        } catch (error) {
          result.status = 'FAIL';
          result.error = error.message;
        } finally {
          result.duration_ms = Math.round(performance.now() - start);
        }
      } else {
        result.error = signal?.aborted ? '验收中断' : setupError;
      }
      results.push(result);
      console.log(`[${result.status}] ${game.name} · ${label}`);
      if (result.status === 'FAIL') console.error(result.error);
    }
    const count = status => results.filter(result => result.status === status).length;
    const passed = count('PASS');
    console.log(`浏览器验收：${passed}/${results.length} 通过，${count('FAIL')} 失败，${count('NOT_RUN')} 未运行`);
    return {passed, setup_error: setupError ?? null, results};
  } finally {
    signal?.removeEventListener('abort', abort);
    await browser?.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const {passed, results} = await verifyBrowser(process.argv[2] ?? 'http://127.0.0.1:8173');
  if (passed !== results.length) process.exitCode = 1;
}
