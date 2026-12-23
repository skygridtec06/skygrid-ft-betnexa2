const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const callbackRoutesPath = path.join(__dirname, 'callback.routes.js');

function makeSupabaseMock() {
  return {
    from() {
      const query = {
        select() { return query; },
        eq() { return query; },
        or() { return query; },
        update() { return query; },
        insert() { return query; },
        upsert() { return query; },
        onConflict() { return query; },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        then(resolve, reject) {
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

function loadCallbackRouter({ user }) {
  const adminNotifications = [];
  let balanceRefreshes = 0;
  const supabase = makeSupabaseMock();
  const dependencyMocks = new Map([
    ['../services/database.js', supabase],
    ['../services/paymentCache.js', {}],
    ['../services/adminDarajaTestFundingService', {}],
    ['../services/userDarajaFundingService', {}],
    ['../services/smsService.js', {
      sendDepositSms: async () => true,
      sendAdminDepositNotification: async (...args) => {
        adminNotifications.push(args);
        return true;
      },
    }],
    ['../services/adminDepositNotificationService', {}],
    ['../services/darajaB2CService', {
      requestAccountBalanceQuery: async () => {
        balanceRefreshes += 1;
        return { conversationId: 'balance-query' };
      },
    }],
    ['../services/betnexaIdService.js', {
      findUserByBetnexaId: async () => user,
      findUserByPhoneNumber: async () => user,
    }],
    ['../utils/c2bPhoneUtils.js', { getC2bPayerPhone: async () => '' }],
  ]);
  const originalLoad = Module._load;

  Module._load = function (request, parent, isMain) {
    if (parent && path.resolve(parent.filename) === callbackRoutesPath && dependencyMocks.has(request)) {
      return dependencyMocks.get(request);
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[callbackRoutesPath];
    return {
      router: require(callbackRoutesPath),
      adminNotifications,
      getBalanceRefreshes: () => balanceRefreshes,
    };
  } finally {
    Module._load = originalLoad;
  }
}

function getC2BConfirmationHandler(router) {
  const route = router.stack.find((layer) => layer.route?.path === '/c2b-confirmation');
  assert.ok(route, 'C2B confirmation route should be registered');
  return route.route.stack[0].handle;
}

function makeResponse() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test('C2B confirmation sends the admin SMS without waiting for the balance callback', async () => {
  const user = {
    id: 'user-1',
    username: 'Example User',
    phone_number: '254712345678',
    account_balance: 100,
    stakeable_balance: 100,
    created_at: '2024-01-02T10:00:00.000Z',
  };
  const { router, adminNotifications, getBalanceRefreshes } = loadCallbackRouter({ user });
  const response = makeResponse();

  await getC2BConfirmationHandler(router)({
    body: {
      TransID: 'C2B123',
      TransAmount: '500',
      BillRefNumber: 'BNX001234',
      MSISDN: '254712345678',
    },
  }, response);

  assert.equal(response.body.ResultCode, '0');
  assert.equal(adminNotifications.length, 1);
  assert.equal(adminNotifications[0][3], 'C2B');
  assert.equal(adminNotifications[0][6].accountNumber, 'BNX001234');
  assert.equal(adminNotifications[0][6].validC2B, true);
  assert.equal(getBalanceRefreshes(), 1);
});

test('unmatched C2B confirmation sends a mismatch SMS with the supplied account number', async () => {
  const { router, adminNotifications, getBalanceRefreshes } = loadCallbackRouter({ user: null });
  const response = makeResponse();

  await getC2BConfirmationHandler(router)({
    body: {
      TransID: 'C2BMISMATCH1',
      TransAmount: '500',
      BillRefNumber: 'UNKNOWN-ACCOUNT',
      MSISDN: '254712345678',
      FirstName: 'Offline',
      LastName: 'Payer',
    },
  }, response);

  assert.equal(response.body.ResultCode, '0');
  assert.equal(adminNotifications.length, 1);
  assert.equal(adminNotifications[0][3], 'mismatch');
  assert.equal(adminNotifications[0][6].accountNumber, 'UNKNOWN-ACCOUNT');
  assert.equal(adminNotifications[0][6].validC2B, true);
  assert.equal(getBalanceRefreshes(), 1);
});
