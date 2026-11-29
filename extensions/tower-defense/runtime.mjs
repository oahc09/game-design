import {BaseRuntime, makeSpec} from '../../src/core/index.mjs';
import {validateSchema} from '../../src/core/schema.mjs';

export const manifest = {
  id: 'tower_defense', version: '0.1.0', rulesVersion: 'tower_defense_v0.1',
  simulationModes: ['FIXED_STEP'], requiredCapabilities: ['grid', 'fixed_step', 'combat', 'events'],
  contentTypes: ['level', 'challenge'], playerModels: [],
};

const boardLimit = 32;
const integer = (minimum, maximum) => ({type: 'integer', minimum, maximum});
const closed = properties => ({type: 'object', properties, required: Object.keys(properties), additionalProperties: false});
const cell = {type: 'array', minItems: 2, maxItems: 2, items: integer(0, boardLimit - 1)};
export const extensionSchema = closed({
  width: integer(2, boardLimit), height: integer(2, boardLimit),
  path: {type: 'array', minItems: 2, maxItems: 64, items: cell},
  starting_gold: integer(0, 10000), lives: integer(1, 1000),
  tower: closed({cost: integer(1, 1000), range: integer(1, boardLimit),
    damage: integer(1, 1000), cooldown_ticks: integer(1, 600)}),
  waves: {type: 'array', minItems: 1, maxItems: 32, items: closed({
    at: integer(0, 10000), count: integer(1, 30), interval: integer(1, 600),
    hp: integer(1, 1000), ticks_per_cell: integer(1, 600), reward: integer(0, 1000),
  })},
});

const configOf = content => content?.extensions?.tower_defense ?? content;
const sameCell = (a, b) => a[0] === b[0] && a[1] === b[1];

function routeFor(path) {
  const route = [[...path[0]]];
  for (const [x, y] of path.slice(1)) {
    const [fromX, fromY] = route.at(-1);
    if ((x === fromX) === (y === fromY)) return null;
    const dx = Math.sign(x - fromX), dy = Math.sign(y - fromY);
    const length = Math.abs(x - fromX) + Math.abs(y - fromY);
    for (let i = 1; i <= length; i++) route.push([fromX + dx * i, fromY + dy * i]);
  }
  return route;
}

function inside({width, height}, cell) {
  return Array.isArray(cell) && cell.length === 2
    && Number.isInteger(cell[0]) && Number.isInteger(cell[1])
    && cell[0] >= 0 && cell[0] < width && cell[1] >= 0 && cell[1] < height;
}

export function validateContent(content) {
  const config = configOf(content);
  const path = 'content.extensions.tower_defense';
  const errors = validateSchema(config, extensionSchema, path);
  if (errors.length) return errors;
  const route = routeFor(config.path);
  if (!route || route.some(cell => !inside(config, cell)) || new Set(route.map(cell => cell.join(','))).size !== route.length) {
    return [{code: 'INVALID_PATH', path: path + '.path', message: 'Path must stay on board and use non-overlapping orthogonal segments'}];
  }
  return [];
}

function scheduleFor(waves) {
  return waves.flatMap((wave, waveIndex) => Array.from({length: wave.count}, (_, index) => ({
    tick: wave.at + index * wave.interval, wave: waveIndex,
    hp: wave.hp, ticks_per_cell: wave.ticks_per_cell, reward: wave.reward,
  }))).sort((a, b) => a.tick - b.tick || a.wave - b.wave);
}

function distanceSquared(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
}

export class Runtime extends BaseRuntime {
  reset({seed = 1, content = this.spec.content} = {}) {
    const errors = validateContent(content);
    if (errors.length) throw new Error(errors.map(error => error.code).join(','));
    const config = configOf(content);
    this.state = {
      ...this.resetBase(seed),
      width: config.width, height: config.height, route: routeFor(config.path),
      gold: config.starting_gold, lives: config.lives, tower: {...config.tower},
      schedule: scheduleFor(config.waves), nextSpawn: 0, nextEnemy: 0, enemies: [], towers: [],
    };
    return this.clone();
  }

  previewPlacement(cell, state = this.state) {
    if (state.terminal) return {allowed: false, reason: 'TERMINAL'};
    if (!inside(state, cell)) return {allowed: false, reason: 'INVALID_CELL'};
    if (state.route.some(point => sameCell(point, cell))) return {allowed: false, reason: 'PATH_BLOCKED'};
    if (state.towers.some(tower => sameCell(tower.cell, cell))) return {allowed: false, reason: 'OCCUPIED'};
    if (state.gold < state.tower.cost) return {allowed: false, reason: 'INSUFFICIENT_GOLD'};
    return {allowed: true, cost: state.tower.cost};
  }

  step({action = 'NOOP', tick} = {}) {
    const state = this.state;
    if (state.terminal) return this.reject('TERMINAL');
    if (tick !== undefined && tick !== state.tick) return this.reject('TICK_MISMATCH');
    const command = action === 'NOOP' ? 'wait' : action?.command;
    if (command !== 'place' && command !== 'wait') return this.reject('INVALID_ACTION');
    const placement = command === 'place' ? this.previewPlacement(action.cell) : null;
    if (placement && !placement.allowed) return this.reject(placement.reason);

    const previous = this.begin(action, tick);
    const events = [];
    if (placement) {
      const tower = {id: state.towers.length, cell: [...action.cell], ready_tick: state.tick};
      state.gold -= placement.cost;
      state.towers.push(tower);
      events.push({type: 'TowerPlaced', tower_id: tower.id, cell: tower.cell, cost: placement.cost});
    }

    while (state.schedule[state.nextSpawn]?.tick === state.tick) {
      const spawn = state.schedule[state.nextSpawn++];
      const enemy = {...spawn, id: state.nextEnemy++, progress: 0, next_move: state.tick + spawn.ticks_per_cell};
      state.enemies.push(enemy);
      events.push({type: 'EnemySpawned', enemy_id: enemy.id, wave: enemy.wave});
    }
    state.enemies = state.enemies.filter(enemy => {
      if (enemy.next_move !== state.tick) return true;
      enemy.progress++;
      enemy.next_move += enemy.ticks_per_cell;
      if (enemy.progress < state.route.length - 1) return true;
      state.lives = Math.max(0, state.lives - 1);
      events.push({type: 'EnemyLeaked', enemy_id: enemy.id, lives: state.lives});
      return false;
    });

    for (const tower of state.towers) {
      if (tower.ready_tick > state.tick) continue;
      let target;
      for (const enemy of state.enemies) {
        if (distanceSquared(tower.cell, state.route[enemy.progress]) > state.tower.range ** 2) continue;
        if (!target || enemy.progress > target.progress || (enemy.progress === target.progress && enemy.id < target.id)) target = enemy;
      }
      if (!target) continue;
      tower.ready_tick = state.tick + state.tower.cooldown_ticks;
      target.hp = Math.max(0, target.hp - state.tower.damage);
      events.push({type: 'DamageApplied', tower_id: tower.id, enemy_id: target.id, hp: target.hp});
      if (target.hp === 0) {
        state.gold += target.reward;
        state.enemies = state.enemies.filter(enemy => enemy.id !== target.id);
        events.push({type: 'EnemyDefeated', enemy_id: target.id, reward: target.reward});
      }
    }
    state.tick++;
    if (state.lives === 0) state.terminal = {status: 'LOSE', reason: 'BASE_DEPLETED'};
    else if (state.nextSpawn === state.schedule.length && !state.enemies.length) state.terminal = {status: 'WIN', reason: 'WAVES_RESOLVED'};
    if (state.terminal) events.push({type: 'ObjectiveCompleted', outcome: state.terminal});
    return this.finish(previous, events);
  }
}

export function exampleSpec(overrides = {}) {
  const cells = Array.from({length: boardLimit}, (_, index) => index);
  return makeSpec(manifest.id, 'FIXED_STEP', {
    width: 5, height: 3, path: [[0, 1], [4, 1]], starting_gold: 5, lives: 1,
    tower: {cost: 5, range: 2, damage: 2, cooldown_ticks: 2},
    waves: [{at: 0, count: 2, interval: 1, hp: 2, ticks_per_cell: 2, reward: 3}],
    ...overrides,
  }, {type: 'composite', fields: {
    command: {type: 'discrete', values: ['place', 'wait']},
    cell: {type: 'multi_discrete', values: [cells, cells]},
  }});
}
