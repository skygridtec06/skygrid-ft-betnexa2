const path = require('path');

if (process.env.NODE_ENV !== 'production') {
  require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
}

if (!process.env.SUPABASE_SERVICE_KEY) {
  throw new Error('SUPABASE_SERVICE_KEY is required to run the match-event worker');
}

const { startMatchEventScheduler, stopMatchEventScheduler } = require('./services/matchScheduler');
const refreshIntervalMs = Number(process.env.MATCH_EVENT_REFRESH_INTERVAL_MS || 10000);

if (!Number.isInteger(refreshIntervalMs) || refreshIntervalMs < 1000 || refreshIntervalMs > 20000) {
  throw new Error('MATCH_EVENT_REFRESH_INTERVAL_MS must be an integer between 1000ms and 20000ms');
}

startMatchEventScheduler(refreshIntervalMs);

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  stopMatchEventScheduler();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
