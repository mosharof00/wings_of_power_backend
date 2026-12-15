import { AgeGroup } from 'prisma/generated/client';

/** D71: game timer seconds. Fixed onto a match at creation. */
export interface GameTimers {
  buzzSeconds: number;
  answerSeconds: number;
  stealSeconds: number;
  defenseSeconds: number;
  finalVoteSeconds: number;
  shootoutSeconds: number;
}

export type GameTimerKey = keyof GameTimers;

export const TIMER_KEYS: GameTimerKey[] = [
  'buzzSeconds',
  'answerSeconds',
  'stealSeconds',
  'defenseSeconds',
  'finalVoteSeconds',
  'shootoutSeconds',
];

/** D71 defaults: more time for younger readers. */
export const DEFAULT_GAME_TIMERS: Record<AgeGroup, GameTimers> = {
  [AgeGroup.AGE_6_9]: {
    buzzSeconds: 30,
    answerSeconds: 30,
    stealSeconds: 20,
    defenseSeconds: 150,
    finalVoteSeconds: 45,
    shootoutSeconds: 60,
  },
  [AgeGroup.AGE_10_13]: {
    buzzSeconds: 20,
    answerSeconds: 20,
    stealSeconds: 15,
    defenseSeconds: 120,
    finalVoteSeconds: 35,
    shootoutSeconds: 60,
  },
  [AgeGroup.ADULTS]: {
    buzzSeconds: 15,
    answerSeconds: 15,
    stealSeconds: 10,
    defenseSeconds: 90,
    finalVoteSeconds: 25,
    shootoutSeconds: 60,
  },
};

/** Allowed admin range per timer, in seconds (API.md). */
export const TIMER_RANGES: Record<GameTimerKey, [number, number]> = {
  buzzSeconds: [5, 120],
  answerSeconds: [5, 120],
  stealSeconds: [5, 60],
  defenseSeconds: [30, 300],
  finalVoteSeconds: [10, 120],
  shootoutSeconds: [15, 180],
};

/** Timers used when a match has no saved timers (matches created before D71). */
export const FALLBACK_AGE_GROUP: AgeGroup = AgeGroup.AGE_6_9;

/** Youngest first: the order used to pick a mixed match's age group. */
const AGE_ORDER: AgeGroup[] = [
  AgeGroup.AGE_6_9,
  AgeGroup.AGE_10_13,
  AgeGroup.ADULTS,
];

export function ageGroupFromAge(
  age: number | null | undefined,
): AgeGroup | null {
  if (typeof age !== 'number' || !Number.isFinite(age)) return null;
  if (age <= 9) return AgeGroup.AGE_6_9;
  if (age <= 13) return AgeGroup.AGE_10_13;
  return AgeGroup.ADULTS;
}

/** The youngest age group present; FALLBACK_AGE_GROUP when none is known. */
export function youngestAgeGroup(
  groups: Array<AgeGroup | null | undefined>,
): AgeGroup {
  const known = groups.filter((g): g is AgeGroup => !!g);
  if (known.length === 0) return FALLBACK_AGE_GROUP;
  return known.reduce((youngest, g) =>
    AGE_ORDER.indexOf(g) < AGE_ORDER.indexOf(youngest) ? g : youngest,
  );
}

/** Read a match's saved timers. Any missing or invalid value falls back. */
export function parseMatchTimers(json: unknown): GameTimers {
  const fallback = DEFAULT_GAME_TIMERS[FALLBACK_AGE_GROUP];
  if (!json || typeof json !== 'object') return { ...fallback };
  const source = json as Record<string, unknown>;
  const timers = { ...fallback };
  for (const key of TIMER_KEYS) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      timers[key] = value;
    }
  }
  return timers;
}

export const secondsToMs = (seconds: number) => Math.round(seconds * 1000);
