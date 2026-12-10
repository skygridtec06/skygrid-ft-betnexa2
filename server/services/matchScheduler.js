/**
 * Match Event Scheduler
 * Background service that checks and executes due match events
 * The persistent worker refreshes schedules periodically and arms local timers.
 */

const supabase = require('./database');
const { checkAndExecutePendingEvents } = require('./matchEventService');

let schedulerActive = false;
let schedulerInterval = null;
let cycleInProgress = false;
let refreshInProgress = false;
const eventTimers = new Map();
const MAX_TIMEOUT_MS = 2147483647;

function timestampAsUtc(value) {
  const timestamp = String(value || '');
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) ? timestamp : `${timestamp}Z`;
}

async function runPendingMatchEventsCycle() {
  if (cycleInProgress) {
    return { success: true, skipped: true, processedGames: 0, dueEvents: 0, results: [] };
  }
  cycleInProgress = true;

  try {
    const now = new Date().toISOString();

    // Scan due events directly so kickoff can fire for upcoming matches.
    const { data: dueEvents, error } = await supabase
      .from('match_events')
      .select('game_id, event_type, scheduled_at')
      .eq('is_active', true)
      .is('executed_at', null)
      .or(`execution_started_at.is.null,execution_started_at.lt.${new Date(Date.now() - 10 * 60 * 1000).toISOString()}`)
      .lte('scheduled_at', now)
      .order('scheduled_at', { ascending: true })
      .limit(100);

    if (error) {
      console.warn('⚠️ Error fetching due match events for scheduler:', error.message);
      return { success: false, error: error.message, processedGames: 0 };
    }

    if (!dueEvents || dueEvents.length === 0) {
      return { success: true, processedGames: 0, dueEvents: 0, results: [] };
    }

    const uniqueGameIds = [...new Set(dueEvents.map((event) => event.game_id).filter(Boolean))];
    const results = [];

    for (const gameId of uniqueGameIds) {
      const result = await checkAndExecutePendingEvents(gameId);
      results.push({ gameId, ...result });
    }

    return {
      success: true,
      processedGames: uniqueGameIds.length,
      dueEvents: dueEvents.length,
      results,
    };
  } catch (err) {
    console.error('❌ Exception in match event scheduler cycle:', err.message);
    return { success: false, error: err.message, processedGames: 0 };
  } finally {
    cycleInProgress = false;
  }
}

/**
 * Start the background match event scheduler
 * @param {number} intervalMs - How often to refresh scheduled events (default: 15000ms)
 */
function startMatchEventScheduler(intervalMs = 10000) {
  if (schedulerActive) {
    console.log('⚠️ Match event scheduler already running');
    return;
  }

  console.log(`✅ Starting Match Event Scheduler (refreshing every ${intervalMs}ms)`);
  schedulerActive = true;

  const refreshScheduledEvents = async () => {
    if (!schedulerActive || refreshInProgress) return;
    refreshInProgress = true;

    try {
      const staleClaimBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { data: events, error } = await supabase
        .from('match_events')
        .select('id, scheduled_at')
        .eq('is_active', true)
        .is('executed_at', null)
        .or(`execution_started_at.is.null,execution_started_at.lt.${staleClaimBefore}`)
        .order('scheduled_at', { ascending: true })
        .limit(1000);

      if (error) {
        throw new Error(`Could not refresh scheduled match events: ${error.message}`);
      }
      if (!schedulerActive) return;

      const activeEventIds = new Set((events || []).map((event) => event.id));
      for (const [eventId, scheduledEvent] of eventTimers) {
        if (!activeEventIds.has(eventId)) {
          clearTimeout(scheduledEvent.timer);
          eventTimers.delete(eventId);
        }
      }

      for (const event of events || []) {
        const scheduledAt = String(event.scheduled_at);
        const existing = eventTimers.get(event.id);
        if (existing?.scheduledAt === scheduledAt) continue;

        if (existing) clearTimeout(existing.timer);

        const scheduledMs = new Date(timestampAsUtc(scheduledAt)).getTime();
        if (Number.isNaN(scheduledMs)) {
          console.error(`❌ Invalid scheduled_at for match event ${event.id}: ${scheduledAt}`);
          continue;
        }

        const delay = Math.max(0, scheduledMs - Date.now());
        const runScheduledEvent = async () => {
          eventTimers.delete(event.id);
          const result = await runPendingMatchEventsCycle();
          if (result.skipped) {
            const retryTimer = setTimeout(() => {
              void runScheduledEvent();
            }, 1000);
            eventTimers.set(event.id, { scheduledAt, timer: retryTimer });
            return;
          }
          if (!result.success) {
            console.error('❌ Match event timer execution failed:', result.error);
          }
          await refreshScheduledEvents();
        };
        const timer = setTimeout(() => {
          void runScheduledEvent();
        }, Math.min(delay, MAX_TIMEOUT_MS));

        eventTimers.set(event.id, { scheduledAt, timer });
      }
    } catch (error) {
      console.error('❌ Match event schedule refresh failed:', error.message);
    } finally {
      refreshInProgress = false;
    }
  };

  void refreshScheduledEvents();
  schedulerInterval = setInterval(() => {
    void refreshScheduledEvents();
  }, intervalMs);

  console.log('🎯 Match Event Scheduler started successfully');
}

/**
 * Stop the background match event scheduler
 */
function stopMatchEventScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
  for (const scheduledEvent of eventTimers.values()) {
    clearTimeout(scheduledEvent.timer);
  }
  eventTimers.clear();
  schedulerActive = false;
  console.log('⛔ Match Event Scheduler stopped');
}

/**
 * Check if scheduler is currently running
 */
function isSchedulerActive() {
  return schedulerActive;
}

/**
 * Execute pending events for a specific game (manual trigger)
 */
async function executePendingEventsManually(gameId) {
  console.log(`⚡ Manual trigger of pending events for game ${gameId}`);
  return await checkAndExecutePendingEvents(gameId);
}

module.exports = {
  startMatchEventScheduler,
  stopMatchEventScheduler,
  isSchedulerActive,
  executePendingEventsManually,
  runPendingMatchEventsCycle,
};
