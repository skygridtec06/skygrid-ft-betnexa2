CREATE TABLE IF NOT EXISTS public.sms_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL DEFAULT 'TextSMS',
  recipient TEXT NOT NULL,
  normalized_recipient TEXT,
  shortcode TEXT,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'failed')),
  provider_message_id TEXT,
  response_code TEXT,
  response_description TEXT,
  error_message TEXT,
  provider_response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sms_history_created_at
  ON public.sms_history (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sms_history_status_created_at
  ON public.sms_history (status, created_at DESC);

ALTER TABLE public.sms_history ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.sms_history TO service_role;
