
-- Delete on-chain scanned deposits (those with tx_hash + log_index set).
-- Manual deposits (no tx_hash) are preserved. Wallet balance is independent —
-- the next sync reads the real on-chain balance.
DELETE FROM public.wallet_transactions
 WHERE type = 'deposit'
   AND tx_hash IS NOT NULL
   AND log_index IS NOT NULL;

-- Also clear the matching activity log entries so the wallet activity feed
-- doesn't reference the deleted rows.
DELETE FROM public.wallet_activity
 WHERE action = 'deposit.confirmed';

-- Reset wallet_chain_state so the next scan walks from the configured
-- lookback window forward and only the EOA-origin transfers get credited.
DELETE FROM public.wallet_chain_state;
