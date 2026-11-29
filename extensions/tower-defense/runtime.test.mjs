import test from 'node:test';
import assert from 'node:assert/strict';
import {FixedStepClock} from '../../src/core/index.mjs';
import {registry, getArchetype} from '../index.mjs';
import {validateSpec} from '../../src/core/validate.mjs';
import {recordReplay, runReplay} from '../../src/core/replay.mjs';

const pkg = getArchetype('tower_defense');
const place = cell => ({command: 'place', cell});
const wave = at => ({at, count: 1, interval: 1, hp: 2, ticks_per_cell: 1, reward: 3});

test('tower placements preserve the fixed route and wave outcomes match the deterministic replay', () => {
  const spec = pkg.exampleSpec({waves: [wave(0), wave(0)]});
  assert.equal(validateSpec(spec, registry).status, 'PASS');
  const game = new pkg.Runtime(spec);
  const initial = game.reset({seed: 11});
  assert.deepEqual(game.previewPlacement([2, 1]), {allowed: false, reason: 'PATH_BLOCKED'});
  assert.equal(game.step({action: place([2, 1])}).accepted, false);
  assert.deepEqual(game.state, initial);

  const actions = [place([1, 0]), 'NOOP', 'NOOP'];
  const replay = recordReplay(pkg, spec, {seed: 11, actions});
  assert.deepEqual(replay.actions.flatMap(step => step.events.filter(event => event.type === 'EnemyDefeated')
    .map(event => event.enemy_id)), [0, 1]);
  const result = runReplay(replay, getArchetype);
  assert.equal(result.status, 'PASS');
  assert.equal(result.final_state.gold, 6);
  assert.equal(result.final_state.terminal.status, 'WIN');

  for (const hz of [30, 60, 144]) {
    const clock = new FixedStepClock(60);
    game.reset({seed: 11});
    let tick = 0;
    for (let i = 0; i < Math.ceil(actions.length * hz / 60); i++) {
      clock.advance(1 / hz, () => { if (tick < actions.length) game.step({action: actions[tick++]}); });
    }
    assert.equal(tick, actions.length);
    assert.deepEqual(game.state, result.final_state);
  }
});

test('same tick leak and kill pays only the kill and loss takes priority', () => {
  const spec = pkg.exampleSpec({width: 4, path: [[0, 1], [3, 1]], waves: [wave(0), wave(3)]});
  const game = new pkg.Runtime(spec);
  game.reset({seed: 11});
  for (let i = 0; i < 3; i++) game.step();
  const result = game.step({action: place([0, 0])});
  assert.deepEqual(result.events.map(event => event.type), [
    'TowerPlaced', 'EnemySpawned', 'EnemyLeaked', 'DamageApplied', 'EnemyDefeated', 'ObjectiveCompleted',
  ]);
  assert.equal(result.terminal.status, 'LOSE');
  assert.equal(result.nextState.gold, 3);
  assert.equal(game.step().accepted, false);
  assert.deepEqual(game.state, result.nextState);
});
