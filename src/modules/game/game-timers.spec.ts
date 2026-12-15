import { AgeGroup } from 'prisma/generated/client';
import {
  ageGroupFromAge,
  DEFAULT_GAME_TIMERS,
  parseMatchTimers,
  youngestAgeGroup,
} from './game-timers';

describe('game timers (D71)', () => {
  it('maps ages to bands', () => {
    expect(ageGroupFromAge(6)).toBe(AgeGroup.AGE_6_9);
    expect(ageGroupFromAge(9)).toBe(AgeGroup.AGE_6_9);
    expect(ageGroupFromAge(10)).toBe(AgeGroup.AGE_10_13);
    expect(ageGroupFromAge(13)).toBe(AgeGroup.AGE_10_13);
    expect(ageGroupFromAge(14)).toBe(AgeGroup.ADULTS);
    expect(ageGroupFromAge(null)).toBeNull();
  });

  it('a mixed match takes the youngest group; unknown falls back to 6–9', () => {
    expect(youngestAgeGroup([AgeGroup.ADULTS, AgeGroup.AGE_10_13])).toBe(
      AgeGroup.AGE_10_13,
    );
    expect(youngestAgeGroup([AgeGroup.ADULTS, null, AgeGroup.AGE_6_9])).toBe(
      AgeGroup.AGE_6_9,
    );
    expect(youngestAgeGroup([null, undefined])).toBe(AgeGroup.AGE_6_9);
  });

  it('younger groups get more time by default', () => {
    const young = DEFAULT_GAME_TIMERS[AgeGroup.AGE_6_9];
    const old = DEFAULT_GAME_TIMERS[AgeGroup.ADULTS];
    expect(young.buzzSeconds).toBeGreaterThan(old.buzzSeconds);
    expect(young.answerSeconds).toBeGreaterThan(old.answerSeconds);
    expect(young.finalVoteSeconds).toBeGreaterThan(old.finalVoteSeconds);
  });

  it('parseMatchTimers falls back per field to the 6–9 defaults', () => {
    expect(parseMatchTimers(null)).toEqual(DEFAULT_GAME_TIMERS.AGE_6_9);
    expect(
      parseMatchTimers({
        buzzSeconds: 12,
        answerSeconds: 'x',
        stealSeconds: -1,
      }),
    ).toEqual({
      ...DEFAULT_GAME_TIMERS.AGE_6_9,
      buzzSeconds: 12,
    });
  });
});
