CREATE TABLE IF NOT EXISTS public.scheduled_bet_sms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bet_id TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'cancelled')),
  execution_started_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  sms_sent BOOLEAN,
  error_message TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_bet_sms_active_bet
  ON public.scheduled_bet_sms (bet_id)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_scheduled_bet_sms_due
  ON public.scheduled_bet_sms (scheduled_at)
  WHERE status = 'pending';

ALTER TABLE public.scheduled_bet_sms ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.scheduled_bet_sms TO service_role;
