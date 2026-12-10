const assert = require('node:assert/strict');
const Module = require('node:module');
const { after, test } = require('node:test');

const databasePath = require.resolve('./database');
const settlementPath = require.resolve('./gameSettlementService');
const servicePath = require.resolve('./matchEventService');
const originalDatabaseModule = require.cache[databasePath];
const originalSettlementModule = require.cache[settlementPath];
const originalServiceModule = require.cache[servicePath];

const state = {
  claimAvailable: true,
  gameUpdates: [],
  matchEventUpdates: [],
  settlements: [],
};
const game = {
  id: 'game-uuid',
  status: 'live',
  minute: 50,
  is_kickoff_started: true,
  kickoff_start_time: '2026-06-15T15:00:00.000Z',
};

const fakeSupabase = {
  from(table) {
    const query = {
      table,
      operation: null,
      payload: null,
      update(payload) {
        this.operation = 'update';
        this.payload = payload;
        if (table === 'games') state.gameUpdates.push(payload);
        if (table === 'match_events') state.matchEventUpdates.push(payload);
        return this;
      },
      select() {
        return this;
      },
      eq() {
        return this;
      },
      is() {
        return this;
      },
      or() {
        return this;
      },
      single() {
        if (table === 'games' && this.operation === 'update') {
          return Promise.resolve({ data: { ...game, ...this.payload }, error: null });
        }
        return Promise.resolve({ data: game, error: null });
      },
      maybeSingle() {
        if (table === 'match_events' && this.payload?.execution_started_at) {
          return Promise.resolve({
            data: state.claimAvailable ? { id: 'event-uuid' } : null,
            error: null,
          });
        }
        return Promise.resolve({ data: { id: 'event-uuid' }, error: null });
      },
    };
    return query;
  },
};

const databaseModule = new Module(databasePath);
databaseModule.filename = databasePath;
databaseModule.loaded = true;
databaseModule.exports = fakeSupabase;
require.cache[databasePath] = databaseModule;

const settlementModule = new Module(settlementPath);
settlementModule.filename = settlementPath;
settlementModule.loaded = true;
settlementModule.exports = {
  settleBetsForGame: async (...args) => {
    state.settlements.push(args);
    return true;
  },
};
require.cache[settlementPath] = settlementModule;
delete require.cache[servicePath];

const { executeEvent } = require('./matchEventService');

after(() => {
  if (originalDatabaseModule) require.cache[databasePath] = originalDatabaseModule;
  else delete require.cache[databasePath];
  if (originalSettlementModule) require.cache[settlementPath] = originalSettlementModule;
  else delete require.cache[settlementPath];
  if (originalServiceModule) require.cache[servicePath] = originalServiceModule;
  else delete require.cache[servicePath];
});

test('ending a match settles its bets before marking the event complete', async () => {
  const result = await executeEvent({
    id: 'event-uuid',
    event_type: 'end',
    event_data: null,
  }, 'game-uuid');

  assert.equal(result.success, true);
  assert.equal(state.gameUpdates.at(-1).status, 'finished');
  assert.equal(state.settlements.length, 1);
  assert.equal(state.settlements[0][0], 'game-uuid');
  assert.equal(state.matchEventUpdates.at(-1).execution_started_at, null);
  assert.ok(state.matchEventUpdates.at(-1).executed_at);
});

test('a claimed event is not executed a second time', async () => {
  state.claimAvailable = false;
  const gameUpdateCount = state.gameUpdates.length;
  const settlementCount = state.settlements.length;

  const result = await executeEvent({
    id: 'event-uuid',
    event_type: 'end',
    event_data: null,
  }, 'game-uuid');

  assert.equal(result.skipped, true);
  assert.equal(state.gameUpdates.length, gameUpdateCount);
  assert.equal(state.settlements.length, settlementCount);
});

test('a scheduled score update changes scores without setting a match minute', async () => {
  state.claimAvailable = true;

  const result = await executeEvent({
    id: 'score-event-uuid',
    event_type: 'score_update',
    event_data: { homeScore: 2, awayScore: 1 },
  }, 'game-uuid');

  assert.equal(result.success, true);
  assert.equal(state.gameUpdates.at(-1).home_score, 2);
  assert.equal(state.gameUpdates.at(-1).away_score, 1);
  assert.equal(Object.hasOwn(state.gameUpdates.at(-1), 'minute'), false);
});

test('halftime sets the displayed match clock to exactly 45 minutes', async () => {
  state.claimAvailable = true;

  const result = await executeEvent({
    id: 'halftime-event-uuid',
    event_type: 'halftime',
    event_data: null,
  }, 'game-uuid');

  const update = state.gameUpdates.at(-1);
  assert.equal(result.success, true);
  assert.equal(update.minute, 45);
  assert.equal(update.game_paused, true);
  assert.equal(update.is_halftime, true);
  assert.equal(Date.parse(update.kickoff_paused_at) - Date.parse(update.kickoff_start_time), 45 * 60 * 1000);
});

test('resuming starts the live clock at 45 minutes and counts upward', async () => {
  state.claimAvailable = true;

  const result = await executeEvent({
    id: 'resume-event-uuid',
    event_type: 'resume',
    event_data: null,
  }, 'game-uuid');

  const update = state.gameUpdates.at(-1);
  assert.equal(result.success, true);
  assert.equal(update.minute, 45);
  assert.equal(update.game_paused, false);
  assert.equal(update.is_halftime, false);
  assert.equal(update.kickoff_paused_at, null);
  assert.ok(Math.abs(Date.parse(update.updated_at) - Date.parse(update.kickoff_start_time) - 45 * 60 * 1000) < 1000);
});
