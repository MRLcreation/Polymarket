-- Persistent, self-learning hostile-market blacklist.
--
-- WHY
-- ---
-- The engine already keeps an in-memory `marketDefenseCooldown` — a market that
-- takes a realized stop is blocked from re-entry for an hour. But that map lives
-- in the worker process, so every deploy/restart WIPES it, and the bot walks
-- straight back into markets it had already learned were hostile. The whole
-- toxicity-regex effort is an attempt to PREDICT which markets will hurt us;
-- this column lets the bot instead REMEMBER which ones actually did, durably.
--
-- On any loss-cut the engine stamps `hostile_until = now() + cooldown` here; at
-- entry it skips every market still inside its cooldown. Learned from real
-- losses, not guessed — and it survives restarts, so repeated deploys can no
-- longer reset the lesson.
--
-- Nullable: a market that has never cut us stays null and is freely quotable.

alter table public.markets
  add column if not exists hostile_until timestamptz;

create index if not exists markets_hostile_until_idx
  on public.markets (hostile_until)
  where hostile_until is not null;

comment on column public.markets.hostile_until is
  'Self-learned blacklist: set to now()+cooldown when a market takes a realized '
  'loss-cut, so the engine will not re-enter it until then. NULL = never hostile.';
