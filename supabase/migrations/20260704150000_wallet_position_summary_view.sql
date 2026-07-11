-- Create wallet_position_summary view in public schema
-- Calculates the count of distinct topics (markets), total YES shares,
-- total NO shares, and open position counts for YES and NO outcomes per wallet.

CREATE OR REPLACE VIEW public.wallet_position_summary AS
SELECT 
    wallet_id,
    COUNT(DISTINCT market_id) AS open_topics_count,
    COALESCE(SUM(CASE WHEN (UPPER(outcome) = 'YES' OR outcome IS NULL) THEN quantity ELSE 0 END), 0) AS total_yes_shares,
    COALESCE(SUM(CASE WHEN UPPER(outcome) = 'NO' THEN quantity ELSE 0 END), 0) AS total_no_shares,
    COUNT(CASE WHEN (UPPER(outcome) = 'YES' OR outcome IS NULL) THEN 1 END) AS open_yes_positions,
    COUNT(CASE WHEN UPPER(outcome) = 'NO' THEN 1 END) AS open_no_positions
FROM public.positions
WHERE status = 'open' AND quantity > 0
GROUP BY wallet_id;

-- Grant permissions for reading the view
GRANT SELECT ON public.wallet_position_summary TO authenticated;
GRANT SELECT ON public.wallet_position_summary TO service_role;
