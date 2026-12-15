import { HttpException } from '@nestjs/common';
import { AgeGroup } from 'prisma/generated/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_GAME_TIMERS } from './game-timers';
import { TimerConfigService } from './timer-config.service';

describe('TimerConfigService (D71)', () => {
  let prisma: any;
  let service: TimerConfigService;

  beforeEach(() => {
    prisma = {
      user: { findUnique: jest.fn() },
      classMembership: { findFirst: jest.fn() },
      gameTimerConfig: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn(),
      },
    };
    service = new TimerConfigService(prisma as unknown as PrismaService);
  });

  it('GET returns all three age groups with defaults when nothing is saved', async () => {
    prisma.user.findUnique.mockResolvedValue({ school_id: 'school-1' });

    const res = await service.getConfig('admin-1');

    expect(res.data.items.map((i) => i.ageGroup)).toEqual([
      AgeGroup.AGE_6_9,
      AgeGroup.AGE_10_13,
      AgeGroup.ADULTS,
    ]);
    expect(res.data.items[0]).toMatchObject({
      ...DEFAULT_GAME_TIMERS.AGE_6_9,
      updatedAt: null,
    });
  });

  it('PATCH merges the given fields onto defaults and upserts one group', async () => {
    prisma.user.findUnique.mockResolvedValue({ school_id: 'school-1' });
    prisma.gameTimerConfig.upsert.mockImplementation(async (args: any) => ({
      school_id: 'school-1',
      age_group: AgeGroup.AGE_10_13,
      ...args.create,
      updated_at: new Date('2026-12-15T10:00:00Z'),
    }));

    const res = await service.updateConfig('admin-1', {
      ageGroup: AgeGroup.AGE_10_13,
      buzzSeconds: 25,
    });

    const call = prisma.gameTimerConfig.upsert.mock.calls[0][0];
    expect(call.where).toEqual({
      school_id_age_group: {
        school_id: 'school-1',
        age_group: AgeGroup.AGE_10_13,
      },
    });
    expect(call.update.buzz_seconds).toBe(25);
    expect(call.update.answer_seconds).toBe(
      DEFAULT_GAME_TIMERS.AGE_10_13.answerSeconds,
    );
    expect(res.data.buzzSeconds).toBe(25);
  });

  it('an admin without a school gets 400', async () => {
    prisma.user.findUnique.mockResolvedValue({ school_id: null });
    await expect(service.getConfig('admin-1')).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('age group: approved class beats age; age band next; unknown is null', async () => {
    prisma.classMembership.findFirst.mockResolvedValueOnce({
      class: { age_group: AgeGroup.AGE_10_13 },
    });
    expect(await service.ageGroupOf('u-class')).toBe(AgeGroup.AGE_10_13);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();

    prisma.classMembership.findFirst.mockResolvedValueOnce(null);
    prisma.user.findUnique.mockResolvedValueOnce({ age: 15 });
    expect(await service.ageGroupOf('u-age')).toBe(AgeGroup.ADULTS);

    prisma.classMembership.findFirst.mockResolvedValueOnce(null);
    prisma.user.findUnique.mockResolvedValueOnce({ age: null });
    expect(await service.ageGroupOf('u-none')).toBeNull();
  });

  it("a mixed match uses the youngest group and that school's saved row", async () => {
    jest
      .spyOn(service, 'ageGroupOf')
      .mockResolvedValueOnce(AgeGroup.ADULTS)
      .mockResolvedValueOnce(AgeGroup.AGE_6_9);
    prisma.gameTimerConfig.findUnique.mockResolvedValue({
      school_id: 'school-1',
      age_group: AgeGroup.AGE_6_9,
      buzz_seconds: 40,
      answer_seconds: 40,
      steal_seconds: 20,
      defense_seconds: 180,
      final_vote_seconds: 60,
      shootout_seconds: 60,
    });

    const resolved = await service.resolveForUsers('school-1', ['a', 'b']);

    expect(resolved.ageGroup).toBe(AgeGroup.AGE_6_9);
    expect(resolved.timers.buzzSeconds).toBe(40);
  });
});
