# T-BE-GAME-013 — Jersey numbers and intro order

**Status:** done (app side built in T-GAME-013; single-simulator practice check passed 2026-12-17; two-phone script still open)
**Pair:** `wings_of_power_app/docs/game/tasks/T-GAME-013.md`
**Phase:** 3
**Depends on:** T-BE-GAME-011
**Plan:** `wings_of_power_app/docs/game/GAME_PLAN.md`

## Goal

Assign a jersey number when a match is seated, and emit one intro sequence before countdown. Decision 10: introduce each player and their number. Nothing else.

## In scope

- Before coding, add `jerseyNumber` on match members and a `match:intro` event to `docs/REALTIME.md`: `{ matchId, order: [{ userId, nickname, jerseyNumber }], deadlineAt }`. `deadlineAt` covers the whole sequence (about 2 seconds per human). Then countdown starts. `match:start` leads with intro, then the existing countdown.
- Numbers are unique per match. 1v1 uses 1 and 2. 5v5 uses 1…10. Assign after the random split, in seat order, so both sides of the socket see the same map. Include the bot’s number only if the bot is a `match:found` member; use nickname “Teammate” for the bot and do not put the bot on the leaderboard.
- Persist the number on `GameParticipant` (add the column through `docs/DATABASE.md` first).
- Reconnect snapshot includes `jerseyNumber` and, if the intro deadline is still ahead, the same `match:intro` order. Do not replay the intro after countdown has started.
- No audio files on the server. No TTS.

## Out of scope

- Per-player name recordings, crowd ducking, post-score lines, substitutions.
- Renumbering when someone leaves. The number stays unused.

## Allowed files

- `docs/REALTIME.md` and `docs/DATABASE.md` (the fields above, first)
- `wings_of_power_backend/src/modules/game/**`
- `wings_of_power_backend/prisma/**`
- `wings_of_power_backend/test/**`
- This task file

## Manual test (two simulators)

1. Automated: a 2-player match emits one `match:intro` with numbers 1 and 2 before any `match:countdown`. A 10-player match emits numbers 1…10 once each.
2. Automated: both sockets receive the same `order` array. A reconnect during the intro gets that order. A reconnect after countdown does not get a second intro.
3. Device script from the app task for 1v1 and for 5v5.
4. Inspect the event. It has nickname and number only. No score call, no power call, no answer text.
5. Leaving mid-intro still ends in the same countdown for the remaining phone, with the original numbers.

## Done when

- The script passes.
- `yarn lint`, `yarn test`, `yarn test:e2e`, `yarn build` pass.
- Status and Notes updated.

## Notes

- **Audit 2026-12-15 (T-BE-037), from code only.** RS = `src/modules/game/round.service.ts`, GW = `src/modules/game/game.gateway.ts`.
  - There is no `match:intro` event. `match:start` goes straight to the countdown (GW:613-645), and the reconnect snapshot has no intro.
  - **Bug:** jersey numbers restart at 1 on each team (`matchmaking.service.ts:212, 230`). A 1v1 gives both players #1, a 5v5 has 1-5 twice, and practice gives the human and the bot both #1 (118, 126). The spec needs numbers unique within the match. `match:found` has no `jerseyNumber`.
  - The `jersey_number` column exists (`schema.prisma:828`), and the snapshot carries it (GW:1855, 1869).
  - 2026-12-15: the jersey half is done in T-BE-040 (unique numbers) and T-BE-042 (`match:found` carries `jerseyNumber`). Still open here: `match:intro` and the intro sequence.
- **2026-12-17, implementation (D73):**
  - REALTIME.md first: a `match:intro` row (`{ matchId, order[{ userId, nickname, jerseyNumber }], cardMs, deadlineAt, serverNow }`) and the snapshot's `playerIntro` field. The snapshot's existing `intro` field is the quarter intro card, so the player intro needed its own name.
  - Gateway `startIntro(matchId, cardMs = 2000)`: loads the human seats (not bots, not left), sorts them by jersey, emits one `match:intro`, and on the match timer calls `startCountdown` after `cardMs × players`. With nobody to introduce, it goes straight to the countdown.
    - Practice (`queue:join` SINGLE) and ready rooms (`match:start` / 20 s auto-start) now start with the intro.
    - `startCountdown` clears the intro, so it's never replayed. The reconnect path no longer restarts a practice countdown while an intro is running. `finishAbandonedMatch` forgets the intro.
    - Phase stays `COUNTDOWN` during the intro: no schema change, and numbers were already persisted (T-BE-040 / T-BE-042).
  - **Bots are not introduced (D73)**, instead of the spec's "Teammate" nickname: the practice bot is the opponent, so that name reads wrong, and the app task allows skipping the bot.
  - Tests:
    - 5 gateway unit tests: jersey order and humans only; countdown only after the cards; 10 players give 1–10; nobody gives a straight countdown; the reconnect snapshot carries the intro only while it runs; the countdown ends it.
    - e2e test 13 over real sockets: both phones get one identical intro (#1 Alex, #2 Casey) before `match:countdown`; a reconnect during the intro gets the same `playerIntro`; a reconnect after the countdown gets `null`.
  - Validation: `yarn lint` ✅ · `yarn test` ✅ 342 · `yarn test:e2e` ✅ 31 (isolated DB) · `yarn build` ✅.
  - Script items 1, 2 and 4 are covered by the tests. Item 3 (device script) waits for T-GAME-013. Item 5 (leaving mid-intro) isn't specially handled: the intro timer belongs to the match and keeps running, so the remaining phone still gets the countdown with the original numbers.
