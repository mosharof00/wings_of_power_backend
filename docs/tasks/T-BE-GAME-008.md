# T-BE-GAME-008 — Finish the match and write kindness

**Status:** partial
**Pair:** `wings_of_power_app/docs/game/tasks/T-GAME-008.md`
**Phase:** 1
**Depends on:** T-BE-GAME-007
**Plan:** `wings_of_power_app/docs/game/GAME_PLAN.md`

## Goal

After Q4 round-complete, emit `match:finished`, set the winner from the Vs score, and write one `PointsLedger` kindness row per human who earned Q2 kindness. The leaderboard endpoint sums those rows.

## In scope

- Winner is the team with the higher Vs score (`baskets * 3`). If the Vs scores tie, compare `score_kindness`. If those also tie, `winnerTeamId` is null (D23). Do not flip a coin.
- Persist `phase: FINISHED`, `finished_at`, `winner_team_id`.
- `match:finished` `{ matchId, winnerTeamId, scores, kindness }` as in REALTIME.md. `kindness` is per participant: user id, nickname, avatar, amount. Bots are in `scores` and omitted from the ledger.
- `PointsLedger` from DATABASE.md: `kindness_amount` 50, `amount` 50, `source` a game value, `ref_type` `GameMatch`, `ref_id` the match. One row per awarding. Re-reading finish must not insert a second row.
- `GET /api/student/leaderboard?scope=school` returns nickname, avatar, kindness sum. No hero name. `scope=class` may return the same list until classes exist; document that in Notes. Add the route to `docs/API.md` only if the query name differs — the path is already specified.
- Add `PointsLedger` and a `PointsSource` value if missing. Do not store this in template `User.points`.

## Out of scope

- Teacher award rows.
- Badge grants.
- Admin match history routes.

## Allowed files

- `docs/DATABASE.md` only to note the game `PointsSource` value if it is not already there (edit before the migration)
- `wings_of_power_backend/src/modules/game/**`
- `wings_of_power_backend/src/modules/` student leaderboard controller if you place it next to an existing student module; otherwise keep it inside `src/modules/game/` and say so in Notes
- `wings_of_power_backend/prisma/**`
- `wings_of_power_backend/test/**`
- This task file

## Manual test (two simulators)

1. Automated: higher basket count wins even if the other team has more kindness. Equal baskets and equal kindness yield null. Equal baskets and higher kindness wins.
2. Automated: finish twice (replay the handler) inserts one ledger row.
3. Automated: bot kindness is not a ledger row. Human +50 is.
4. Device: both phones receive the same `winnerTeamId`. Leaderboard on each phone shows Alex’s sum increased by the match and not by a second visit.
5. A student who was not in the match gets 403 on `GET /api/game/matches/:id` and a leaderboard list that does not include private answers.

## Done when

- The script passes.
- `yarn lint`, `yarn test`, `yarn test:e2e`, `yarn build` pass.
- Status and Notes updated.

## Notes

- **Audit 2026-12-15 (T-BE-037), from code only.** RS = `src/modules/game/round.service.ts`, GW = `src/modules/game/game.gateway.ts`.
  - Done: FINISHED, `finished_at` and winner are saved (RS:1395-1402). `GAME_KINDNESS` exists. The leaderboard route exists (`src/modules/points/leaderboard.controller.ts`). Others get 403 on someone else's match. Bots get no ledger rows (RS:584).
  - Missing: no kindness tie-break. The winner is decided by `score_baskets` only, and equal baskets give null (RS:1384-1392). D23 says only "a tie sends null". Logged in OPEN_QUESTIONS.
  - Missing: the `match:finished` `kindness` payload is keyed by team id (RS:1416-1422), not per participant with user id, nickname, avatar and amount.
  - Divergence: kindness ledger rows are written during Q2 (`submitQ2Answer`, RS:585-605) with `ref_type: 'GameRound'`, not at finish with `GameMatch`. Keep this: D19 says "kindness already ledgered stays" after a forfeit.
  - Missing: `finishMatch` has no check against running twice, and `PointsLedger` has no unique constraint. Duplicates are prevented only by a findFirst inside the transaction (RS:591).
  - **Bug:** the leaderboard sums `kindness_amount` from every source (`points.service.ts:518-526`). Decision 5 and DATABASE.md say `source = GAME_KINDNESS` only. No current non-game source writes kindness above 0, so totals are correct today, but they'll break as soon as one does.
  - Missing tests: finishing twice, tie-break, bot vs human ledger rows, leaderboard happy path.
  - Badge evaluation at finish is not wired. Follow-up: T-BE-038.
- **D67 (15 Dec):** an equal Vs score gives null, with no kindness tie-break. The tie-break wording in this spec is superseded; current code is correct.
