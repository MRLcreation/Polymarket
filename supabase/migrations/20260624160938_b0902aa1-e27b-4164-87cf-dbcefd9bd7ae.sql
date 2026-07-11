DELETE FROM public.wallet_activity
WHERE action = 'deposit.confirmed'
  AND COALESCE(details->>'chain', '') IN ('polygon', 'ethereum', 'base', 'arbitrum', 'optimism');

DELETE FROM public.wallet_transactions
WHERE type = 'deposit'
  AND tx_hash IS NOT NULL
  AND COALESCE(chain, '') IN ('polygon', 'ethereum', 'base', 'arbitrum', 'optimism');

DELETE FROM public.wallet_chain_state
WHERE chain IN ('polygon', 'ethereum', 'base', 'arbitrum', 'optimism');