import {BaseRuntime, clone, makeSpec} from '../../src/core/index.mjs';
import {validateSchema} from '../../src/core/schema.mjs';

export const manifest = {
  id: 'card_game', version: '0.1.0', rulesVersion: 'card_game_v0.1',
  simulationModes: ['TURN_BASED'], requiredCapabilities: ['turn_based', 'events', 'rng'],
  contentTypes: ['level', 'challenge'], playerModels: [],
};

const maxDeck = 48;
const defaults = [
  {name: 'Strike', cost: 1, damage: 2},
  {name: 'Guard', cost: 1, shield: 2},
  {name: 'Heavy Strike', cost: 2, damage: 4},
  {name: 'Focus', cost: 0, damage: 1},
];
const integer = (minimum, maximum) => ({type: 'integer', minimum, maximum});
export const extensionSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    zones: {const: ['deck', 'hand', 'discard']},
    opening_hand_size: integer(1, maxDeck),
    mana: integer(0, 100),
    cards: {type: 'array', minItems: 1, maxItems: maxDeck, items: {
      type: 'object', required: ['name', 'cost'], additionalProperties: false,
      properties: {name: {type: 'string', minLength: 1}, cost: integer(0, 100),
        damage: integer(0, 100), shield: integer(0, 100), copies: integer(1, maxDeck)},
    }},
  },
};

const configOf = content => content?.extensions?.card_game ?? content;

export function validateContent(content) {
  const config = configOf(content);
  const path = 'content.extensions.card_game';
  const errors = validateSchema(config, extensionSchema, path);
  if (errors.length) return errors;
  const count = (config.cards ?? defaults).reduce((sum, card) => sum + (card.copies ?? 3), 0);
  return count < (config.opening_hand_size ?? 3) || count > maxDeck
    ? [{code: 'INVALID_DECK_SIZE', path, message: 'Deck must cover the opening hand and contain at most 48 cards'}]
    : [];
}

function shuffle(cards, seed) {
  let random = seed >>> 0;
  for (let i = cards.length - 1; i > 0; i--) {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0;
    const j = Math.floor(random / 4294967296 * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function draw(state, seat) {
  const player = state.players[seat];
  if (!player.deck.length && player.discard.length) {
    player.deck = shuffle(player.discard.splice(0), state.seed + seat + state.tick);
  }
  if (player.deck.length) player.hand.push(player.deck.pop());
}

export class Runtime extends BaseRuntime {
  reset({seed = 1, content = this.spec.content} = {}) {
    const errors = validateContent(content);
    if (errors.length) throw new Error(errors.map(error => error.code).join(','));
    const config = configOf(content);
    const deck = (config.cards ?? defaults).flatMap(card => Array(card.copies ?? 3).fill(card));
    const manaMax = config.mana ?? 3;
    const state = {
      ...this.resetBase(seed), seed, active_player: 0, phase: 'MAIN', mana_max: manaMax,
      players: [0, 1].map(seat => ({health: 20, mana: manaMax, shield: 0,
        deck: shuffle(clone(deck), seed + seat * 199), hand: [], discard: []})),
    };
    for (const seat of [0, 1]) {
      for (let i = 0; i < (config.opening_hand_size ?? 3); i++) draw(state, seat);
    }
    this.state = state;
    return this.clone();
  }

  observe(state = this.state, observer = {}) {
    const seat = state.active_player;
    const active = state.players[seat];
    const out = {
      tick: state.tick, terminal: state.terminal, phase: state.phase, active_player: seat,
      mana: active.mana, health: state.players.map(player => player.health),
      zones: state.players.map(({deck, hand, discard}) =>
        ({deck_count: deck.length, hand_count: hand.length, discard_count: discard.length})),
      pending_action_count: 0,
    };
    if (observer.mode === 'FULL_STATE' && observer.privileged === true) return this.clone(state);
    if (observer.seat === seat) out.own_hand = active.hand;
    return clone(out);
  }

  step({action, tick} = {}) {
    const state = this.state;
    if (state.terminal) return this.reject('TERMINAL');
    if (tick !== undefined && tick !== state.tick) return this.reject('TICK_MISMATCH');
    const type = action?.type;
    const seat = state.active_player;
    const player = state.players[seat];
    const slot = action?.slot;
    const card = Number.isInteger(slot) && slot >= 0 ? player.hand[slot] : undefined;
    if (!['play', 'draw', 'pass'].includes(type)
      || (type === 'play' && (!card || card.cost > player.mana))
      || (type === 'draw' && !player.deck.length)) return this.reject('INVALID_ACTION');

    const previous = this.begin(action, tick);
    const events = [];
    if (type === 'play') {
      const opponent = state.players[1 - seat];
      player.mana -= card.cost;
      player.discard.push(...player.hand.splice(slot, 1));
      opponent.health = Math.max(0, opponent.health - (card.damage ?? 0));
      player.shield += card.shield ?? 0;
      events.push({type: 'PLAY', player: seat, card: card.name, cost: card.cost, damage: card.damage ?? 0});
      if (opponent.health === 0) {
        state.terminal = {status: 'WIN', reason: 'OPPONENT_DEFEATED'};
        events.push({type: 'REVEAL', winner: seat});
      } else if (!player.hand.length) draw(state, seat);
    } else if (type === 'pass') {
      state.active_player = 1 - seat;
      state.players[state.active_player].mana = state.mana_max;
      draw(state, state.active_player);
      events.push({type: 'PASS', player: seat});
    } else {
      draw(state, seat);
      events.push({type: 'DRAW', player: seat});
    }
    state.tick++;
    state.turn++;
    return this.finish(previous, events);
  }
}

export function exampleSpec(overrides = {}) {
  return makeSpec(manifest.id, 'TURN_BASED', {zones: ['deck', 'hand', 'discard'], ...overrides}, {
    type: 'composite', fields: {
      type: {type: 'discrete', values: ['play', 'draw', 'pass']},
      slot: {type: 'discrete', values: Array.from({length: maxDeck}, (_, index) => index)},
    },
  });
}
