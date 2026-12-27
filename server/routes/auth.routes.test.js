const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const databasePath = require.resolve('../services/database.js');
const smsServicePath = require.resolve('../services/smsService.js');
const betnexaIdServicePath = require.resolve('../services/betnexaIdService.js');
const authRoutesPath = require.resolve('./auth.routes.js');

function installModuleMock(path, exports) {
  const mockedModule = new Module(path);
  mockedModule.filename = path;
  mockedModule.loaded = true;
  mockedModule.exports = exports;
  require.cache[path] = mockedModule;
}

function createSupabaseMock({ users = [], onInsert } = {}) {
  const database = {
    users,
    insertAttempts: 0,
    onInsert: onInsert || (async (row, state) => {
      const created = {
        ...row,
        id: 'new-user-id',
        created_at: '2026-12-10T12:00:00.000Z',
      };
      state.users.push(created);
      return { data: created, error: null };
    }),
  };

  const supabase = {
    from(table) {
      assert.equal(table, 'users');
      const query = {
        mode: null,
        filters: [],
        limitValue: Infinity,
        rows: [],
        select() {
          if (this.mode !== 'insert') this.mode = 'select';
          return this;
        },
        eq(field, value) {
          this.filters.push((row) => row[field] === value);
          return this;
        },
        in(field, values) {
          this.filters.push((row) => values.includes(row[field]));
          return this;
        },
        ilike(field, value) {
          const normalizedValue = value.replace(/\\([\\%_])/g, '$1').toLowerCase();
          this.filters.push((row) => String(row[field] || '').toLowerCase() === normalizedValue);
          return this;
        },
        limit(value) {
          this.limitValue = value;
          return this;
        },
        insert(rows) {
          this.mode = 'insert';
          this.rows = rows;
          return this;
        },
        single() {
          return this.execute();
        },
        async execute() {
          if (this.mode === 'insert') {
            database.insertAttempts += 1;
            return database.onInsert(this.rows[0], database);
          }
          const matches = database.users.filter((row) => this.filters.every((filter) => filter(row)));
          return { data: matches.slice(0, this.limitValue), error: null };
        },
        then(resolve, reject) {
          return this.execute().then(resolve, reject);
        },
      };
      return query;
    },
  };

  return { supabase, database };
}

function loadSignupHandler(supabase) {
  const originalModules = new Map(
    [databasePath, smsServicePath, betnexaIdServicePath, authRoutesPath]
      .map((path) => [path, require.cache[path]])
  );

  installModuleMock(databasePath, supabase);
  installModuleMock(smsServicePath, { sendWelcomeSms: async () => ({ success: true }) });
  installModuleMock(betnexaIdServicePath, { generateUniqueBetnexaId: async () => 'B222' });
  delete require.cache[authRoutesPath];

  const router = require(authRoutesPath);
  const signupRoute = router.stack.find((layer) => layer.route?.path === '/signup');
  const handler = signupRoute.route.stack[0].handle;

  return {
    handler,
    restore() {
      for (const [path, originalModule] of originalModules) {
        if (originalModule) require.cache[path] = originalModule;
        else delete require.cache[path];
      }
    },
  };
}

async function callSignup(handler, body) {
  const response = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };

  await handler({ body }, response);
  return response;
}

test('signup retry signs in when the account was created by a request whose response was lost', async (t) => {
  const user = {
    id: 'existing-user-id',
    username: 'Test User',
    email: 'test@example.com',
    phone_number: '+254712345678',
    password: '1234',
    account_balance: 0,
    total_bets: 0,
    total_winnings: 0,
    created_at: '2026-12-10T12:00:00.000Z',
  };
  const { supabase, database } = createSupabaseMock({ users: [user] });
  const route = loadSignupHandler(supabase);
  t.after(route.restore);

  const response = await callSignup(route.handler, {
    username: 'Test User',
    email: 'test@example.com',
    phone: '0712345678',
    password: '1234',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.alreadyRegistered, true);
  assert.equal(response.body.user.id, user.id);
  assert.equal(database.insertAttempts, 0);
});

test('signup does not log in an existing phone when the password is different', async (t) => {
  const { supabase, database } = createSupabaseMock({
    users: [{
      id: 'existing-user-id',
      username: 'Test User',
      phone_number: '0712345678',
      password: '9999',
    }],
  });
  const route = loadSignupHandler(supabase);
  t.after(route.restore);

  const response = await callSignup(route.handler, {
    username: 'Test User',
    email: 'test@example.com',
    phone: '0712345678',
    password: '1234',
  });

  assert.equal(response.statusCode, 409);
  assert.equal(response.body.success, false);
  assert.equal(database.insertAttempts, 0);
});

test('signup retry recovers an account created by a concurrent request', async (t) => {
  const racedUser = {
    id: 'raced-user-id',
    username: 'Test User',
    email: 'test@example.com',
    phone_number: '254712345678',
    password: '1234',
    account_balance: 0,
    total_bets: 0,
    total_winnings: 0,
  };
  const { supabase, database } = createSupabaseMock({
    onInsert: async (_row, state) => {
      state.users.push(racedUser);
      return { data: null, error: { code: '23505', message: 'duplicate key' } };
    },
  });
  const route = loadSignupHandler(supabase);
  t.after(route.restore);

  const response = await callSignup(route.handler, {
    username: 'Test User',
    email: 'test@example.com',
    phone: '0712345678',
    password: '1234',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.alreadyRegistered, true);
  assert.equal(response.body.user.id, racedUser.id);
  assert.equal(database.insertAttempts, 1);
});

test('signup permits a display name already used by another account', async (t) => {
  const { supabase, database } = createSupabaseMock({
    users: [{
      id: 'existing-user-id',
      username: 'joseph',
      email: 'other@example.com',
      phone_number: '0711111111',
      password: '9999',
    }],
  });
  const route = loadSignupHandler(supabase);
  t.after(route.restore);

  const response = await callSignup(route.handler, {
    username: 'joseph',
    email: 'test@example.com',
    phone: '0712345678',
    password: '1234',
  });

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.success, true);
  assert.equal(response.body.user.username, 'joseph');
  assert.equal(database.insertAttempts, 1);
});

test('signup identifies when the email belongs to a different phone account', async (t) => {
  const { supabase, database } = createSupabaseMock({
    users: [{
      id: 'existing-user-id',
      username: 'Other User',
      email: 'test@example.com',
      phone_number: '0711111111',
      password: '9999',
    }],
  });
  const route = loadSignupHandler(supabase);
  t.after(route.restore);

  const response = await callSignup(route.handler, {
    username: 'Test User',
    email: 'test@example.com',
    phone: '0712345678',
    password: '1234',
  });

  assert.equal(response.statusCode, 409);
  assert.match(response.body.message, /email address already exists/i);
  assert.equal(database.insertAttempts, 0);
});
