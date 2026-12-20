-- A/B test telemetry for D'Tunes Web AI recommendation engines (Mercury vs Groq).
-- Stores one privacy-safe row per recommendation AI call with zero raw prompts or user emails.

CREATE TABLE IF NOT EXISTS public.dtunes_ai_ab_events (
    id BIGSERIAL PRIMARY KEY,
    variant TEXT NOT NULL CHECK (variant IN ('mercury', 'groq')),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    caller TEXT NOT NULL,
    user_hash TEXT NOT NULL DEFAULT 'anonymous',
    ok BOOLEAN NOT NULL,
    reason TEXT,
    status_code INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    fallback_used BOOLEAN NOT NULL DEFAULT FALSE,
    primary_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dtunes_ai_ab_events_variant_caller_created
    ON public.dtunes_ai_ab_events (variant, caller, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dtunes_ai_ab_events_created
    ON public.dtunes_ai_ab_events (created_at DESC);

ALTER TABLE public.dtunes_ai_ab_events ENABLE ROW LEVEL SECURITY;

-- Service role has full access; server routes write with SUPABASE_SERVICE_ROLE_KEY.
-- Anon/authenticated clients may only insert telemetry rows when server runs with anon key,
-- and can never read aggregated experiment data.
DROP POLICY IF EXISTS dtunes_ai_ab_events_insert ON public.dtunes_ai_ab_events;
CREATE POLICY dtunes_ai_ab_events_insert
    ON public.dtunes_ai_ab_events
    FOR INSERT
    TO anon, authenticated, service_role
    WITH CHECK (true);

DROP POLICY IF EXISTS dtunes_ai_ab_events_service_read ON public.dtunes_ai_ab_events;
CREATE POLICY dtunes_ai_ab_events_service_read
    ON public.dtunes_ai_ab_events
    FOR SELECT
    TO service_role
    USING (true);

REVOKE SELECT, UPDATE, DELETE ON public.dtunes_ai_ab_events FROM anon, authenticated;
GRANT INSERT ON public.dtunes_ai_ab_events TO anon, authenticated, service_role;
GRANT SELECT ON public.dtunes_ai_ab_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.dtunes_ai_ab_events_id_seq TO anon, authenticated, service_role;

-- Side-by-side summary view for comparing Mercury vs Groq in the Supabase SQL Editor.
CREATE OR REPLACE VIEW public.dtunes_ai_ab_summary AS
SELECT
    variant,
    provider,
    model,
    caller,
    COUNT(*) AS total_calls,
    COUNT(*) FILTER (WHERE ok) AS ok_calls,
    ROUND(100.0 * COUNT(*) FILTER (WHERE ok) / NULLIF(COUNT(*), 0), 2) AS success_rate_pct,
    ROUND(100.0 * COUNT(*) FILTER (WHERE fallback_used) / NULLIF(COUNT(*), 0), 2) AS fallback_rate_pct,
    ROUND(AVG(duration_ms)::numeric, 0) AS avg_latency_ms,
    PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)::integer AS p95_latency_ms,
    COUNT(*) FILTER (WHERE reason = 'parse_error') AS parse_errors,
    COUNT(*) FILTER (WHERE reason = 'timeout') AS timeouts,
    COUNT(*) FILTER (WHERE reason = 'throttled') AS throttled_calls,
    MIN(created_at) AS first_seen_at,
    MAX(created_at) AS last_seen_at
FROM public.dtunes_ai_ab_events
GROUP BY variant, provider, model, caller;

REVOKE ALL ON public.dtunes_ai_ab_summary FROM anon, authenticated;
GRANT SELECT ON public.dtunes_ai_ab_summary TO service_role;
