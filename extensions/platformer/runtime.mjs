import {BaseRuntime, clone, makeSpec} from '../../src/core/index.mjs';
import {validateSchema} from '../../src/core/schema.mjs';

export const manifest = {
  id: 'platformer',
  version: '0.1.0',
  rulesVersion: 'platformer_v0.1',
  simulationModes: ['FIXED_STEP'],
  requiredCapabilities: ['spatial2d', 'fixed_step', 'events'],
  contentTypes: ['level', 'challenge'],
  playerModels: [],
};

export const TICK_RATE = 60;
export const DEFAULT_PHYSICS = Object.freeze({
  move_speed: 5,
  jump_speed: 9,
  gravity: 24,
  capsule_radius: 0.3,
  capsule_height: 1.5,
});
const FALL_MARGIN = 12;
const coordinate = {type: 'number', minimum: -10000, maximum: 10000};
const positive = {type: 'number', exclusiveMinimum: 0, maximum: 10000};
const tuple = (...prefixItems) => ({type: 'array', prefixItems, minItems: prefixItems.length, items: false});
const point = tuple(coordinate, coordinate);
const closed = properties => ({type: 'object', properties, additionalProperties: false});

export const extensionSchema = {
  ...closed({
    player_start: point,
    platforms: {type: 'array', minItems: 1, maxItems: 256, items: tuple(coordinate, coordinate, positive, positive)},
    generation_physics: closed(Object.fromEntries(Object.keys(DEFAULT_PHYSICS).map(key => [key, positive]))),
    checkpoint: point,
  }),
  required: ['player_start', 'platforms'],
};

const configOf = content => content?.extensions?.platformer ?? content;

export function validateContent(content) {
  const config = configOf(content);
  const path = 'content.extensions.platformer';
  const errors = validateSchema(config, extensionSchema, path);
  if (errors.length) return errors;
  const physics = {...DEFAULT_PHYSICS, ...config.generation_physics};
  if (physics.capsule_height < 2 * physics.capsule_radius) {
    errors.push({code: 'INVALID_CAPSULE', path: path + '.generation_physics', message: 'Capsule height must be at least its diameter'});
  }
  const bottom = Math.max(...config.platforms.map(([, y, , height]) => y + height));
  if (config.player_start[1] > bottom + FALL_MARGIN || config.checkpoint?.[1] > bottom + FALL_MARGIN) {
    errors.push({code: 'SPAWN_OUTSIDE_RECOVERY', path, message: 'Spawn and checkpoint must be above the recovery plane'});
  }
  return errors;
}

const overlaps = (x, radius, [left, , width]) => x + radius > left && x - radius < left + width;

function surfaceAt(state, x, fromY, toY) {
  let hit = null;
  for (const platform of state.platforms) {
    const y = platform[1];
    if (y < fromY || y > toY || !overlaps(x, state.capsule.radius, platform)) continue;
    if (!hit || y < hit[1]) hit = platform;
  }
  return hit;
}

function inputOf(action) {
  switch (action) {
    case 'NOOP': return {move: 0, jump: false, checkpoint: false};
    case 'LEFT': return {move: -1, jump: false, checkpoint: false};
    case 'RIGHT': return {move: 1, jump: false, checkpoint: false};
    case 'JUMP': return {move: 0, jump: true, checkpoint: false};
    case 'CHECKPOINT': return {move: 0, jump: false, checkpoint: true};
  }
  if (!action || typeof action !== 'object' || Array.isArray(action)) return null;
  const {type, move = 0, jump, checkpoint} = action;
  if (type !== undefined && !['wait', 'jump', 'checkpoint'].includes(type)) return null;
  if (jump !== undefined && typeof jump !== 'boolean') return null;
  if (checkpoint !== undefined && typeof checkpoint !== 'boolean') return null;
  if (Array.isArray(move) && (move.length !== 2 || !move.every(Number.isFinite))) return null;
  const horizontal = Array.isArray(move) ? move[0] : move;
  if (!Number.isFinite(horizontal) || Math.abs(horizontal) > 1) return null;
  return {move: horizontal, jump: jump === true || type === 'jump', checkpoint: checkpoint === true || type === 'checkpoint'};
}

export class Runtime extends BaseRuntime {
  reset({seed = 1, content = this.spec.content} = {}) {
    const errors = validateContent(content);
    if (errors.length) throw new Error(errors.map(error => error.code).join(','));
    const config = configOf(content);
    const physics = {...DEFAULT_PHYSICS, ...config.generation_physics};
    const [x, y] = config.player_start;
    const [homeX, homeY] = config.checkpoint ?? config.player_start;
    const state = {
      ...this.resetBase(seed),
      player: {x, y}, velocity: {x: 0, y: 0}, checkpoint: {x: homeX, y: homeY},
      physics, capsule: {radius: physics.capsule_radius, height: physics.capsule_height},
      platforms: clone(config.platforms),
      recovery_y: Math.max(...config.platforms.map(([, top, , height]) => top + height)) + FALL_MARGIN,
    };
    state.grounded = Boolean(surfaceAt(state, x, y, y));
    this.state = state;
    return this.clone();
  }

  step({action = 'NOOP', tick} = {}) {
    const state = this.state;
    if (state.terminal) return this.reject('TERMINAL');
    if (tick !== undefined && tick !== state.tick) return this.reject('TICK_MISMATCH');
    const input = inputOf(action);
    if (!input) return this.reject('INVALID_ACTION');

    const previous = this.begin(action, tick);
    const events = [];
    const {player, velocity, physics} = state;
    const oldY = player.y;
    const wasGrounded = state.grounded;
    velocity.x = input.move * physics.move_speed;
    if (input.jump && wasGrounded) {
      velocity.y = -physics.jump_speed;
      state.grounded = false;
      events.push({type: 'JUMP'});
    }
    if (input.checkpoint && state.grounded) {
      state.checkpoint = {...player};
      events.push({type: 'CHECKPOINT', ...state.checkpoint});
    }

    player.x += velocity.x / TICK_RATE;
    velocity.y += physics.gravity / TICK_RATE;
    const nextY = player.y + velocity.y / TICK_RATE;
    const hit = velocity.y >= 0 ? surfaceAt(state, player.x, oldY, nextY) : null;
    player.y = hit ? hit[1] : nextY;
    state.grounded = Boolean(hit);
    if (hit) {
      velocity.y = 0;
      if (!wasGrounded || player.y > oldY) events.push({type: 'LAND'});
      events.push({type: 'COLLIDE', platform: hit});
    }
    if (player.y > state.recovery_y) {
      state.player = {...state.checkpoint};
      state.velocity = {x: 0, y: 0};
      const {x, y} = state.player;
      state.grounded = Boolean(surfaceAt(state, x, y, y));
      events.push({type: 'CHECKPOINT', recovered: true});
    }

    state.tick++;
    return this.finish(previous, events);
  }
}

export function exampleSpec(overrides = {}) {
  return makeSpec(manifest.id, 'FIXED_STEP', {
    player_start: [0, 0],
    platforms: [[0, 0, 4, 1], [6, 2, 4, 1]],
    ...overrides,
  }, {type: 'discrete', values: ['NOOP', 'LEFT', 'RIGHT', 'JUMP', 'CHECKPOINT']});
}
