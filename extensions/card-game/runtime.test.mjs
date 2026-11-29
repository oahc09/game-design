import test from 'node:test';
import assert from 'node:assert/strict';
import {registry, getArchetype} from '../index.mjs';
import {validateSpec} from '../../src/core/validate.mjs';
import {recordReplay, runReplay} from '../../src/core/replay.mjs';
import {createGame, privateHandForCurrentPlayer} from '../../docs/proxy-evaluations/20261114-full-eight/candidate-files/treatment/gd-108/submission/game.mjs';

const pkg = getArchetype('card_game');
const spec = pkg.exampleSpec();

test('card game matches the frozen candidate and keeps private zones out of public observations', () => {
  assert.equal(validateSpec(spec, registry).status, 'PASS');
  const prior = createGame({seed: 11});
  const game = new pkg.Runtime(spec);
  const initial = game.reset({seed: 11});
  const actions = [];
  for (let i = 0; i < 300 && !game.state.terminal; i++) {
    const pub = game.observe();
    assert.deepEqual(pub, prior.snapshot());
    assert.deepEqual(game.observe(game.state, {seat: 1 - pub.active_player}), pub);
    const {own_hand} = game.observe(game.state, {seat: pub.active_player});
    assert.deepEqual(own_hand, privateHandForCurrentPlayer(prior));
    const slot = own_hand.findIndex(card => card.damage > 0 && card.cost <= pub.mana);
    const action = slot < 0 ? {type: 'pass'} : {type: 'play', slot};
    const next = game.step({action, tick: pub.tick});
    const expected = prior.step({action, tick: pub.tick});
    assert.equal(next.accepted, expected.accepted);
    assert.deepEqual(next.events, expected.events);
    actions.push(action);
  }
  assert.deepEqual(game.observe(), prior.snapshot());
  assert.deepEqual(game.state.terminal, {status: 'WIN', reason: 'OPPONENT_DEFEATED'});
  const final = game.clone();
  assert.equal(game.step({action: {type: 'pass'}}).accepted, false);
  assert.deepEqual(game.state, final);
  assert.equal(runReplay(recordReplay(pkg, spec, {seed: 11, actions}), getArchetype).status, 'PASS');
  assert.deepEqual(game.reset({seed: 11}), initial);
});
