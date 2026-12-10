const assert = require('node:assert/strict');
const { test } = require('node:test');
const { processDueScheduledBetSms, sendBetDetailsSms } = require('./betSmsService');

function createBetDatabase(status = 'Open') {
  const state = {
    bet: {
      id: 'bet-1',
      bet_id: 'B-1',
      user_id: 'user-1',
      stake: 50,
      potential_win: 200,
      total_odds: 4,
      status,
    },
    user: {
      phone_number: '0712345678',
      username: 'Customer',
      account_balance: 100,
      winnings_balance: 20,
      total_winnings: 20,
    },
    balanceUpdates: [],
    balanceHistory: [],
    adminLogs: [],
  };

  const db = {
    from(table) {
      return {
        table,
        operation: 'select',
        columns: '',
        payload: null,
        select(columns) {
          this.columns = columns;
          return this;
        },
        update(payload) {
          this.operation = 'update';
          this.payload = payload;
          return this;
        },
        insert(payload) {
          this.operation = 'insert';
          this.payload = payload;
          return this;
        },
        eq() {
          return this;
        },
        limit() {
          return this;
        },
        maybeSingle() {
          return Promise.resolve(this.execute(true));
        },
        single() {
          return Promise.resolve(this.execute(true));
        },
        then(resolve, reject) {
          return Promise.resolve(this.execute(false)).then(resolve, reject);
        },
        execute(single) {
          if (this.table === 'bets') {
            if (this.operation === 'update') {
              Object.assign(state.bet, this.payload);
              return { data: null, error: null };
            }
            return { data: { ...state.bet }, error: null };
          }
          if (this.table === 'users') {
            if (this.operation === 'update') {
              state.balanceUpdates.push(this.payload);
              Object.assign(state.user, this.payload);
              return { data: null, error: null };
            }
            if (this.columns.includes('winnings_balance')) {
              return { data: { ...state.user }, error: null };
            }
            return {
              data: {
                phone_number: state.user.phone_number,
                username: state.user.username,
                account_balance: state.user.account_balance,
              },
              error: null,
            };
          }
          if (this.table === 'admin_logs') {
            if (this.operation === 'insert') {
              state.adminLogs.push(...this.payload);
              return { data: null, error: null };
            }
            return { data: null, error: null };
          }
          if (this.table === 'balance_history') {
            state.balanceHistory.push(...this.payload);
            return { data: null, error: null };
          }
          if (this.table === 'transactions') return { data: null, error: null };
          return { data: null, error: new Error(`Unexpected table ${this.table}`) };
        },
      };
    },
  };

  return { db, state };
}

function createFakeDatabase(jobs) {
  return {
    from(table) {
      return {
        table,
        operation: null,
        payload: null,
        filters: {},
        update(payload) {
          this.operation = 'update';
          this.payload = payload;
          return this;
        },
        select() {
          if (!this.operation) this.operation = 'select';
          return this;
        },
        eq(column, value) {
          this.filters[column] = value;
          return this;
        },
        lt(column, value) {
          this.filters[`${column}_lt`] = value;
          return this;
        },
        lte(column, value) {
          this.filters[`${column}_lte`] = value;
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        maybeSingle() {
          return Promise.resolve(this.execute(true));
        },
        then(resolve, reject) {
          return Promise.resolve(this.execute(false)).then(resolve, reject);
        },
        execute(single) {
          if (this.table !== 'scheduled_bet_sms') {
            return { data: null, error: new Error(`Unexpected table ${this.table}`) };
          }

          if (this.operation === 'select') {
            const due = jobs.filter((job) =>
              job.status === this.filters.status &&
              Date.parse(job.scheduled_at) <= Date.parse(this.filters.scheduled_at_lte),
            );
            return { data: due.map((job) => ({ ...job })), error: null };
          }

          if (this.operation === 'update') {
            const job = jobs.find((candidate) =>
              (!this.filters.id || candidate.id === this.filters.id) &&
              (!this.filters.bet_id || candidate.bet_id === this.filters.bet_id) &&
              (!this.filters.status || candidate.status === this.filters.status) &&
              (!this.filters.status_lt || candidate.status === this.filters.status_lt) &&
              (!this.filters.execution_started_at_lt ||
                Date.parse(candidate.execution_started_at || 0) < Date.parse(this.filters.execution_started_at_lt)),
            );
            if (!job) return { data: null, error: null };

            if (single) {
              Object.assign(job, this.payload);
              return { data: { id: job.id }, error: null };
            }

            Object.assign(job, this.payload);
            return { data: null, error: null };
          }

          return { data: [], error: null };
        },
      };
    },
  };
}

test('scheduled bet SMS is claimed once and becomes terminal after execution', async () => {
  const now = new Date('2026-06-15T15:07:00.000Z');
  const jobs = [{
    id: 'schedule-1',
    bet_id: 'bet-1',
    scheduled_at: '2026-06-15T15:06:00.000Z',
    created_by: 'admin-1',
    status: 'pending',
  }];
  const db = createFakeDatabase(jobs);
  let sendCount = 0;
  const sendBetSms = async () => {
    sendCount += 1;
    return { smsSent: true };
  };

  const firstResult = await processDueScheduledBetSms({ db, now, sendBetSms });
  const retryResult = await processDueScheduledBetSms({ db, now, sendBetSms });

  assert.equal(firstResult.processed, 1);
  assert.equal(firstResult.sent, 1);
  assert.equal(retryResult.processed, 0);
  assert.equal(sendCount, 1);
  assert.equal(jobs[0].status, 'sent');
});

test('bet SMS credits the open bet and includes the updated balance in the message', async () => {
  const { db, state } = createBetDatabase();
  let sentMessage = '';
  const result = await sendBetDetailsSms({
    betId: 'bet-1',
    adminId: 'admin-1',
    adminPhone: '0700000000',
    db,
    sendSmsFn: async (_phone, message) => {
      sentMessage = message;
      return true;
    },
  });

  assert.equal(result.creditApplied, true);
  assert.equal(result.updatedBalance, 300);
  assert.equal(state.user.account_balance, 300);
  assert.equal(state.bet.status, 'Won');
  assert.equal(state.balanceHistory.length, 1);
  assert.equal(state.adminLogs.length, 1);
  assert.match(sentMessage, /new balance is KSH300/);
});

test('sending a win SMS for an already-won bet does not credit the balance twice', async () => {
  const { db, state } = createBetDatabase('Won');
  const result = await sendBetDetailsSms({
    betId: 'bet-1',
    db,
    sendSmsFn: async () => true,
  });

  assert.equal(result.creditApplied, false);
  assert.equal(result.updatedBalance, 100);
  assert.equal(state.balanceUpdates.length, 0);
  assert.equal(state.balanceHistory.length, 0);
});

test('a stale scheduled SMS already triggered by the immediate action is skipped', async () => {
  const now = new Date('2026-06-15T15:07:00.000Z');
  const jobs = [{
    id: 'schedule-2',
    bet_id: 'bet-2',
    scheduled_at: '2026-06-15T15:06:00.000Z',
    created_by: 'admin-1',
    status: 'pending',
  }];
  const db = createFakeDatabase(jobs);
  const result = await processDueScheduledBetSms({
    db,
    now,
    sendBetSms: async () => ({ skipped: true, reason: 'Bet SMS was already triggered.' }),
  });

  assert.equal(result.skipped, 1);
  assert.equal(jobs[0].status, 'cancelled');
  assert.equal(jobs[0].error_message, 'Bet SMS was already triggered.');
});
