import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import {
  AgeGroup,
  GameTimerConfig,
  JoinRequestStatus,
} from 'prisma/generated/client';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateTimerConfigDto } from './dto/timer-config.dto';
import {
  ageGroupFromAge,
  DEFAULT_GAME_TIMERS,
  GameTimers,
  TIMER_KEYS,
  youngestAgeGroup,
} from './game-timers';

const AGE_GROUPS: AgeGroup[] = [
  AgeGroup.AGE_6_9,
  AgeGroup.AGE_10_13,
  AgeGroup.ADULTS,
];

export interface ResolvedTimers {
  ageGroup: AgeGroup;
  timers: GameTimers;
}

/** D71: admin-controlled game timers per age group. */
@Injectable()
export class TimerConfigService {
  constructor(private readonly prisma: PrismaService) {}

  async getConfig(adminId: string) {
    const schoolId = await this.adminSchool(adminId);
    const rows = await this.prisma.gameTimerConfig.findMany({
      where: { school_id: schoolId },
    });
    const items = AGE_GROUPS.map((ageGroup) =>
      this.toItem(
        ageGroup,
        rows.find((row) => row.age_group === ageGroup),
      ),
    );
    return { success: true, data: { items } };
  }

  async updateConfig(adminId: string, dto: UpdateTimerConfigDto) {
    const schoolId = await this.adminSchool(adminId);
    const existing = await this.prisma.gameTimerConfig.findUnique({
      where: {
        school_id_age_group: { school_id: schoolId, age_group: dto.ageGroup },
      },
    });
    const merged: GameTimers = {
      ...(existing
        ? this.fromRow(existing)
        : DEFAULT_GAME_TIMERS[dto.ageGroup]),
    };
    for (const key of TIMER_KEYS) {
      if (typeof dto[key] === 'number') merged[key] = dto[key];
    }
    const columns = this.toColumns(merged);
    const saved = await this.prisma.gameTimerConfig.upsert({
      where: {
        school_id_age_group: { school_id: schoolId, age_group: dto.ageGroup },
      },
      create: { school_id: schoolId, age_group: dto.ageGroup, ...columns },
      update: columns,
    });
    return {
      success: true,
      message: 'Game timers updated',
      data: this.toItem(dto.ageGroup, saved),
    };
  }

  /** Timers for a match: the youngest age group among the given students. */
  async resolveForUsers(
    schoolId: string,
    userIds: string[],
  ): Promise<ResolvedTimers> {
    const groups = await Promise.all(userIds.map((id) => this.ageGroupOf(id)));
    const ageGroup = youngestAgeGroup(groups);
    return { ageGroup, timers: await this.timersFor(schoolId, ageGroup) };
  }

  /** Timers for one student's own age group (How to Play). */
  async resolveForUser(userId: string): Promise<ResolvedTimers> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { school_id: true },
    });
    const ageGroup = youngestAgeGroup([await this.ageGroupOf(userId)]);
    const timers = user?.school_id
      ? await this.timersFor(user.school_id, ageGroup)
      : { ...DEFAULT_GAME_TIMERS[ageGroup] };
    return { ageGroup, timers };
  }

  /** Approved class age group, then the age band, else null. */
  async ageGroupOf(userId: string): Promise<AgeGroup | null> {
    const membership = await this.prisma.classMembership.findFirst({
      where: {
        user_id: userId,
        status: JoinRequestStatus.APPROVED,
        class: { deleted_at: null },
      },
      orderBy: { approved_at: 'desc' },
      select: { class: { select: { age_group: true } } },
    });
    if (membership?.class?.age_group) return membership.class.age_group;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { age: true },
    });
    return ageGroupFromAge(user?.age);
  }

  private async timersFor(
    schoolId: string,
    ageGroup: AgeGroup,
  ): Promise<GameTimers> {
    const row = await this.prisma.gameTimerConfig.findUnique({
      where: {
        school_id_age_group: { school_id: schoolId, age_group: ageGroup },
      },
    });
    return row ? this.fromRow(row) : { ...DEFAULT_GAME_TIMERS[ageGroup] };
  }

  private async adminSchool(adminId: string): Promise<string> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      select: { school_id: true },
    });
    if (!admin) {
      throw new HttpException('Admin user not found', HttpStatus.NOT_FOUND);
    }
    if (!admin.school_id) {
      throw new HttpException(
        'Admin does not belong to a school',
        HttpStatus.BAD_REQUEST,
      );
    }
    return admin.school_id;
  }

  private fromRow(row: GameTimerConfig): GameTimers {
    return {
      buzzSeconds: row.buzz_seconds,
      answerSeconds: row.answer_seconds,
      stealSeconds: row.steal_seconds,
      defenseSeconds: row.defense_seconds,
      finalVoteSeconds: row.final_vote_seconds,
      shootoutSeconds: row.shootout_seconds,
    };
  }

  private toColumns(timers: GameTimers) {
    return {
      buzz_seconds: timers.buzzSeconds,
      answer_seconds: timers.answerSeconds,
      steal_seconds: timers.stealSeconds,
      defense_seconds: timers.defenseSeconds,
      final_vote_seconds: timers.finalVoteSeconds,
      shootout_seconds: timers.shootoutSeconds,
    };
  }

  private toItem(ageGroup: AgeGroup, row?: GameTimerConfig | null) {
    return {
      ageGroup,
      ...(row ? this.fromRow(row) : DEFAULT_GAME_TIMERS[ageGroup]),
      updatedAt: row?.updated_at?.toISOString() ?? null,
    };
  }
}
