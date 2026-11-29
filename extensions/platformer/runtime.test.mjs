import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FixedStepClock} from '../../src/core/index.mjs';
import {validateSpec} from '../../src/core/validate.mjs';
import {recordReplay, runReplay} from '../../src/core/replay.mjs';
import {getArchetype, registry} from '../index.mjs';
import {listArchetypes} from '../../src/archetypes/index.mjs';
import {createGame as baseline} from '../../docs/proxy-evaluations/20261114-full-eight/candidate-files/baseline/gd-071/submission/game.mjs';
import {createGame as treatment} from '../../docs/proxy-evaluations/20261114-full-eight/candidate-files/treatment/gd-071/submission/game.mjs';

const pkg = getArchetype('platformer');
const task = JSON.parse(readFileSync(new URL('../../benchmark-dataset/v0.2/public/tasks.json', import.meta.url)))
  .find(row => row.id === 'gd-071');
const {player_start, platforms, evaluation_protocol: protocol} = task.materials;
const content = {player_start, platforms};
const spec = pkg.exampleSpec(content);

const sequence = (...segments) => segments.flatMap(([ticks, first, rest = first]) =>
  Array.from({length: ticks}, (_, i) => i === 0 ? first : rest));
const wait = {type: 'wait'};
const right = {move: [1, 0]};
const plans = {
  move: sequence([10, wait], [40, right], [20, wait]),
  jump: sequence([10, wait], [10, {type: 'jump'}, wait], [100, wait]),
  checkpoint: sequence([10, wait], [10, right], [10, {type: 'checkpoint'}, wait], [160, right], [90, wait]),
};

function normalized(state) {
  const {tick, terminal, player, velocity, grounded, checkpoint, capsule, platforms} = state;
  return {tick, terminal, player, velocity, grounded, checkpoint, capsule, platforms};
}

function candidateTrace(createGame, seed, actions) {
  const game = createGame({content, seed});
  return actions.map(action => {
    const before = game.snapshot();
    const result = game.step({action, tick: before.tick});
    return {state: normalized(game.snapshot()), events: result.events, accepted: result.accepted};
  });
}

test('extension registration validates fixed-step platformer and chooses the first swept top surface', () => {
  assert(!listArchetypes().includes('platformer'));
  assert.equal(getArchetype('water_sort').manifest.id, 'water_sort');
  assert.equal(validateSpec(spec, registry).status, 'PASS');
  assert.equal(validateSpec(pkg.exampleSpec({platforms: [[0, 0, 0, 1]]}), registry).status, 'FAIL');

  const game = new pkg.Runtime(pkg.exampleSpec({
    platforms: [[-1, 2, 2, 1], [-1, 1, 2, 1]],
    generation_physics: {gravity: 9000},
  }));
  game.reset();
  const result = game.step({action: 'NOOP', tick: 0});
  assert.equal(result.nextState.player.y, 1);
  assert.deepEqual(result.events.map(event => event.type), ['LAND', 'COLLIDE']);
  assert.deepEqual(result.events[1].platform, [-1, 1, 2, 1]);
  assert.equal(game.step({action: 'JUMP', tick: 0}).accepted, false);
});

test('prior candidate inputs agree across 30, 60 and 144 Hz and preserve jump, landing and recovery', () => {
  const eventTypes = trace => trace.flatMap(row => row.events.map(event => event.type));
  const oldJump = eventTypes(candidateTrace(baseline, 11, plans.jump));
  assert.deepEqual(oldJump.filter(type => ['JUMP', 'LAND'].includes(type)), ['JUMP', 'LAND']);
  const oldCheckpoint = candidateTrace(baseline, 11, plans.checkpoint);
  assert(eventTypes(oldCheckpoint).includes('CHECKPOINT'));
  // The y-up candidate encodes recovery as COLLIDE. Verify its teleport and cleared velocity.
  assert(oldCheckpoint.some((row, i) => i && row.events.some(event => event.type === 'COLLIDE')
    && Math.abs(row.state.player.x - oldCheckpoint[i - 1].state.player.x) > 1
    && row.state.velocity.x === 0 && row.state.velocity.y === 0));

  let checked = 0;
  assert.deepEqual(Object.keys(plans), protocol.controls);
  for (const seed of protocol.seeds) for (const [scenario, actions] of Object.entries(plans)) {
    const expected = candidateTrace(treatment, seed, actions);
    for (const rate of protocol.render_fps) for (let repeat = 0; repeat < protocol.input_repeats; repeat++) {
      const clock = new FixedStepClock(60);
      const game = new pkg.Runtime(spec);
      game.reset({seed});
      const trace = [];
      for (let frame = 0; frame < Math.ceil(actions.length * rate / 60); frame++) {
        clock.advance(1 / rate, () => {
          if (trace.length === actions.length) return;
          const result = game.step({action: actions[trace.length], tick: game.state.tick});
          trace.push({state: normalized(result.nextState), events: result.events, accepted: result.accepted});
        });
      }
      assert.deepEqual(trace, expected, `${scenario}, seed ${seed}, rate ${rate}, repeat ${repeat}`);
      if (scenario === 'jump') {
        assert.deepEqual(eventTypes(trace).filter(type => ['JUMP', 'LAND'].includes(type)), ['JUMP', 'LAND']);
        assert(trace.some(row => row.state.player.y < player_start[1] && !row.state.grounded));
      }
      if (scenario === 'checkpoint') {
        const recovered = trace.find(row => row.events.some(event => event.recovered));
        assert(recovered);
        assert.deepEqual(recovered.state.player, recovered.state.checkpoint);
        assert.deepEqual(recovered.state.velocity, {x: 0, y: 0});
        assert(recovered.state.grounded);
      }
      checked++;
    }
  }
  assert.equal(checked, 216);
  assert.equal(runReplay(recordReplay(pkg, spec, {seed: 11, actions: plans.checkpoint}), getArchetype).status, 'PASS');
});
