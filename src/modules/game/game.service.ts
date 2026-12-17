import {
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
} from '@nestjs/common';
import {
  JoinRequestStatus,
  MatchMode,
  TicketStatus,
} from 'prisma/generated/client';
import { parseMatchTimers } from './game-timers';
import { TimerConfigService } from './timer-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ProgressService } from '../progress/progress.service';
import {
  AdminMatchQueryDto,
  JoinQueueDto,
  UpdateEligibilityConfigDto,
} from './dto/game.dto';
import { GameGateway } from './game.gateway';
import { MatchmakingService } from './matchmaking.service';
import { QueueService } from './queue.service';

@Injectable()
export class GameService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly progressService: ProgressService,
    private readonly queueService: QueueService,
    private readonly matchmaking: MatchmakingService,
    @Optional() private readonly timerConfig?: TimerConfigService,
    @Optional() private readonly gateway?: GameGateway,
  ) {}

  async getEligibility(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new HttpException('User not found', HttpStatus.NOT_FOUND);
    }

    const [eligibility, shots] = await Promise.all([
      this.progressService.eligibilityFor(userId),
      this.prisma.gameShootout.aggregate({
        where: { shooter: { user_id: userId } },
        _sum: { xp_awarded: true },
      }),
    ]);
    const result = {
      ...eligibility,
      progress: {
        ...eligibility.progress,
        basketballXp: shots._sum.xp_awarded ?? 0,
      },
    };

    return {
      success: true,
      data: result,
      ...result,
    };
  }

  async getHowToPlay(userId: string) {
    let kindnessPoints = 50;
    // D71: show the caller's own age-group timers.
    const t = this.timerConfig
      ? (await this.timerConfig.resolveForUser(userId)).timers
      : parseMatchTimers(null);

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { school_id: true },
    });

    if (user?.school_id) {
      const pointRule = await this.prisma.pointRule.findFirst({
        where: {
          school_id: user.school_id,
          key: 'KINDNESS_ROUND',
        },
      });
      if (pointRule && typeof pointRule.value_int === 'number') {
        kindnessPoints = pointRule.value_int;
      }
    }

    const payload = {
      quarters: [
        {
          quarter: 1,
          name: 'Warm-Up',
          type: 'Q1_WARMUP',
          questions: 5,
          buzzTimeSeconds: t.buzzSeconds,
          answerTimeSeconds: t.answerSeconds,
          pointsPerBasket: 2,
          description: `Buzz in within ${t.buzzSeconds}s, answer MCQ within ${t.answerSeconds}s. Correct answer earns a shot opportunity for 2 XP.`,
        },
        {
          quarter: 2,
          name: 'Upstander Defense',
          type: 'Q2_DEFENSE',
          questions: 1,
          answerTimeSeconds: t.defenseSeconds,
          kindnessPoints,
          description: `Free-text kindness response in ${t.defenseSeconds}s. Non-empty response awards ${kindnessPoints} kindness points.`,
        },
        {
          quarter: 3,
          name: 'Hobby Trivia',
          type: 'Q3_HOBBY',
          questions: 5,
          buzzTimeSeconds: t.buzzSeconds,
          answerTimeSeconds: t.answerSeconds,
          pointsPerBasket: 2,
          description: `Buzz in within ${t.buzzSeconds}s, answer hobby trivia MCQ within ${t.answerSeconds}s. Correct answer earns a shot opportunity for 2 XP.`,
        },
        {
          quarter: 4,
          name: 'Championship',
          type: 'Q4_CHAMPIONSHIP',
          questions: 3,
          voteTimeSeconds: t.finalVoteSeconds,
          pointsPerBasket: 3,
          description: `Team discussion and majority vote within ${t.finalVoteSeconds}s for 3 questions. Made basket awards 3 XP.`,
        },
      ],
      rules: {
        buzzTimeSeconds: t.buzzSeconds,
        answerTimeSeconds: t.answerSeconds,
        stealTimeSeconds: t.stealSeconds,
        q2TimeSeconds: t.defenseSeconds,
        q4VoteTimeSeconds: t.finalVoteSeconds,
        shootoutTimeSeconds: t.shootoutSeconds,
        kindnessPoints,
        xpPerBasketQ1Q3: 2,
        xpPerBasketQ4: 3,
        powerWingUsesPerMatch: 1,
      },
    };

    return {
      success: true,
      data: payload,
      ...payload,
    };
  }

  async joinQueue(userId: string, dto: JoinQueueDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        memberships: {
          where: { status: JoinRequestStatus.APPROVED },
          include: { class: true },
          orderBy: { created_at: 'desc' },
        },
      },
    });

    if (!user) {
      throw new HttpException('Student not found', HttpStatus.NOT_FOUND);
    }

    const eligibility = await this.progressService.eligibilityFor(userId);
    if (!eligibility.eligible) {
      throw new HttpException(
        'Student is not eligible for game show',
        HttpStatus.UNPROCESSABLE_ENTITY, // 422
      );
    }

    const isMemQueued = this.queueService.isQueued(userId);
    const activeTicket = await this.prisma.matchmakingTicket.findFirst({
      where: {
        user_id: userId,
        status: TicketStatus.WAITING,
      },
    });

    if (isMemQueued || activeTicket) {
      throw new HttpException(
        'Already queued for matchmaking',
        HttpStatus.CONFLICT, // 409
      );
    }

    const schoolId = user.school_id ?? user.memberships?.[0]?.class?.school_id;
    if (!schoolId) {
      throw new HttpException(
        'Student does not belong to a school',
        HttpStatus.BAD_REQUEST,
      );
    }
    const fixtureCode =
      dto.mode === MatchMode.SINGLE &&
      process.env.GAME_FIXTURES === '1' &&
      typeof dto.fixtureCode === 'string' &&
      /^[a-z0-9-]{1,30}$/i.test(dto.fixtureCode)
        ? dto.fixtureCode.toUpperCase()
        : undefined;
    if (dto.mode === MatchMode.SINGLE && !fixtureCode) {
      const { matchId, ticketId } = await this.matchmaking.createPractice(
        userId,
        schoolId,
        user.selected_hero_id,
      );
      const data = { matchId, ticketId, mode: dto.mode };
      return { success: true, data, ...data };
    }

    // MULTIPLAYER (ONE_V_ONE or FIVE_V_FIVE)
    const ticket = await this.prisma.matchmakingTicket.create({
      data: {
        user_id: userId,
        mode: dto.mode,
        status: TicketStatus.WAITING,
      },
    });

    this.queueService.enqueue({
      ticketId: ticket.id,
      userId,
      schoolId,
      mode: dto.mode,
      fixtureCode,
      nickname: user.nickname,
      avatarUrl: user.avatar_url,
    });

    const resultData: {
      ticketId: string;
      mode: MatchMode;
      matchId?: string;
    } = {
      ticketId: ticket.id,
      mode: dto.mode,
    };

    return {
      success: true,
      data: resultData,
      ticketId: ticket.id,
      matchId: undefined,
      mode: dto.mode,
    };
  }

  async cancelQueue(userId: string) {
    await this.prisma.matchmakingTicket.updateMany({
      where: {
        user_id: userId,
        status: TicketStatus.WAITING,
      },
      data: {
        status: TicketStatus.CANCELLED,
      },
    });

    this.queueService.removeFromAll(userId);

    return {
      success: true,
      message: 'Matchmaking ticket cancelled',
    };
  }

  async getMatchSnapshot(userId: string, matchId: string) {
    const match = await this.prisma.gameMatch.findUnique({
      where: { id: matchId },
      include: {
        teams: true,
        participants: {
          include: {
            user: {
              select: {
                id: true,
                nickname: true,
                real_name: true,
                avatar_url: true,
                username: true,
              },
            },
            hero: {
              select: {
                id: true,
                code: true,
                display_name: true,
                art_url: true,
                power_code: true,
                power_label: true,
              },
            },
          },
        },
        rounds: {
          orderBy: { number: 'asc' },
          include: {
            answers: true,
            shootouts: true,
          },
        },
      },
    });

    if (!match) {
      throw new HttpException('Match not found', HttpStatus.NOT_FOUND);
    }

    const isParticipant = match.participants.some((p) => p.user_id === userId);
    if (!isParticipant) {
      throw new HttpException(
        'Forbidden - not a participant in this match',
        HttpStatus.FORBIDDEN, // 403
      );
    }

    const formatted = {
      id: match.id,
      mode: match.mode,
      phase: match.phase,
      schoolId: match.school_id,
      classId: match.class_id,
      packId: match.pack_id,
      startedAt: match.started_at,
      finishedAt: match.finished_at,
      winnerTeamId: match.winner_team_id,
      teams: match.teams.map((t) => ({
        id: t.id,
        matchId: t.match_id,
        label: t.label,
        scoreXp: t.score_xp,
        scoreKindness: t.score_kindness,
        scoreBaskets: t.score_baskets,
      })),
      participants: match.participants.map((p) => ({
        id: p.id,
        matchId: p.match_id,
        teamId: p.team_id,
        userId: p.user_id,
        isBot: p.is_bot,
        jerseyNumber: p.jersey_number,
        heroId: p.hero_id,
        isConnected: p.is_connected,
        leftAt: p.left_at,
        powerUsed: p.power_used,
        nickname: p.user?.nickname ?? (p.is_bot ? 'Bot' : null),
        avatarUrl: p.user?.avatar_url ?? null,
        user: p.user
          ? {
              id: p.user.id,
              nickname: p.user.nickname,
              realName: p.user.real_name,
              avatarUrl: p.user.avatar_url,
              username: p.user.username,
            }
          : null,
        hero: p.hero
          ? {
              id: p.hero.id,
              code: p.hero.code,
              name: p.hero.display_name,
              displayName: p.hero.display_name,
              avatarUrl: p.hero.art_url,
              artUrl: p.hero.art_url,
              powerCode: p.hero.power_code,
              powerLabel: p.hero.power_label,
            }
          : null,
      })),
      rounds: match.rounds.map((r) => ({
        id: r.id,
        number: r.number,
        roundType: r.round_type,
        phase: r.phase,
        deadlineAt: r.deadline_at,
        buzzWinnerId: r.buzz_winner_id,
        answersCount: r.answers.length,
        shootoutsCount: r.shootouts.length,
      })),
      createdAt: match.created_at,
      updatedAt: match.updated_at,
    };

    return {
      success: true,
      data: formatted,
      ...formatted,
    };
  }

  async leaveMatch(userId: string, matchId: string) {
    const match = await this.prisma.gameMatch.findUnique({
      where: { id: matchId },
      include: { participants: true },
    });

    if (!match) {
      throw new HttpException('Match not found', HttpStatus.NOT_FOUND);
    }

    const participant = match.participants.find((p) => p.user_id === userId);
    if (!participant) {
      throw new HttpException(
        'Forbidden - not a participant in this match',
        HttpStatus.FORBIDDEN,
      );
    }

    // D74: the REST leave runs the same steps as `match:leave` (peer_left,
    // presence check, practice finish). A repeated leave changes nothing.
    let updated = participant;
    if (this.gateway) {
      await this.gateway.leaveMatchFor(userId, matchId);
      updated =
        (await this.prisma.gameParticipant.findUnique({
          where: { id: participant.id },
        })) ?? participant;
    } else if (!participant.left_at) {
      updated = await this.prisma.gameParticipant.update({
        where: { id: participant.id },
        data: {
          left_at: new Date(),
          is_connected: false,
        },
      });
    }

    return {
      success: true,
      message: 'Left match successfully',
      data: {
        participantId: updated.id,
        leftAt: updated.left_at,
      },
      leftAt: updated.left_at,
    };
  }

  async listAdminMatches(adminId: string, query: AdminMatchQueryDto) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
    });
    if (!admin) {
      throw new HttpException('Admin user not found', HttpStatus.NOT_FOUND);
    }

    const page = query?.page ? Number(query.page) : 1;
    const perPage = query?.perPage ? Number(query.perPage) : 10;
    const skip = (page - 1) * perPage;

    const where: any = {};
    if (admin.school_id) {
      where.school_id = admin.school_id;
    }
    if (query?.mode) {
      where.mode = query.mode;
    }
    if (query?.phase) {
      where.phase = query.phase;
    }

    const [total, matches] = await Promise.all([
      this.prisma.gameMatch.count({ where }),
      this.prisma.gameMatch.findMany({
        where,
        skip,
        take: perPage,
        orderBy: { created_at: 'desc' },
        include: {
          teams: true,
          participants: {
            include: {
              user: {
                select: {
                  id: true,
                  nickname: true,
                  real_name: true,
                  avatar_url: true,
                  username: true,
                },
              },
              hero: {
                select: {
                  id: true,
                  code: true,
                  display_name: true,
                  art_url: true,
                  power_code: true,
                  power_label: true,
                },
              },
            },
          },
        },
      }),
    ]);

    const formattedMatches = matches.map((m) => ({
      id: m.id,
      mode: m.mode,
      phase: m.phase,
      schoolId: m.school_id,
      classId: m.class_id,
      startedAt: m.started_at,
      finishedAt: m.finished_at,
      winnerTeamId: m.winner_team_id,
      teams: m.teams.map((t) => ({
        id: t.id,
        label: t.label,
        scoreXp: t.score_xp,
        scoreKindness: t.score_kindness,
        scoreBaskets: t.score_baskets,
      })),
      participants: m.participants.map((p) => ({
        id: p.id,
        teamId: p.team_id,
        userId: p.user_id,
        isBot: p.is_bot,
        jerseyNumber: p.jersey_number,
        isConnected: p.is_connected,
        leftAt: p.left_at,
        nickname: p.user?.nickname ?? (p.is_bot ? 'Bot' : null),
        avatarUrl: p.user?.avatar_url ?? null,
      })),
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    }));

    const lastPage = Math.ceil(total / perPage) || 1;

    return {
      success: true,
      data: {
        items: formattedMatches,
        total,
        page,
        perPage,
        lastPage,
      },
      items: formattedMatches,
      total,
      page,
      perPage,
      lastPage,
    };
  }

  async getAdminMatchDetail(adminId: string, matchId: string) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
    });
    if (!admin) {
      throw new HttpException('Admin user not found', HttpStatus.NOT_FOUND);
    }

    const match = await this.prisma.gameMatch.findUnique({
      where: { id: matchId },
      include: {
        teams: true,
        participants: {
          include: {
            user: {
              select: {
                id: true,
                nickname: true,
                real_name: true,
                avatar_url: true,
                username: true,
              },
            },
            hero: {
              select: {
                id: true,
                code: true,
                display_name: true,
                art_url: true,
                power_code: true,
                power_label: true,
              },
            },
          },
        },
        rounds: {
          orderBy: { number: 'asc' },
          include: {
            answers: true,
            shootouts: true,
          },
        },
      },
    });

    if (!match) {
      throw new HttpException('Match not found', HttpStatus.NOT_FOUND);
    }

    if (admin.school_id && match.school_id !== admin.school_id) {
      throw new HttpException(
        'Match not found in your school',
        HttpStatus.NOT_FOUND,
      );
    }

    const formatted = {
      id: match.id,
      mode: match.mode,
      phase: match.phase,
      schoolId: match.school_id,
      classId: match.class_id,
      packId: match.pack_id,
      startedAt: match.started_at,
      finishedAt: match.finished_at,
      winnerTeamId: match.winner_team_id,
      teams: match.teams.map((t) => ({
        id: t.id,
        label: t.label,
        scoreXp: t.score_xp,
        scoreKindness: t.score_kindness,
        scoreBaskets: t.score_baskets,
      })),
      participants: match.participants.map((p) => ({
        id: p.id,
        teamId: p.team_id,
        userId: p.user_id,
        isBot: p.is_bot,
        jerseyNumber: p.jersey_number,
        heroId: p.hero_id,
        isConnected: p.is_connected,
        leftAt: p.left_at,
        powerUsed: p.power_used,
        nickname: p.user?.nickname ?? (p.is_bot ? 'Bot' : null),
        avatarUrl: p.user?.avatar_url ?? null,
        user: p.user
          ? {
              id: p.user.id,
              nickname: p.user.nickname,
              realName: p.user.real_name,
              avatarUrl: p.user.avatar_url,
              username: p.user.username,
            }
          : null,
        hero: p.hero
          ? {
              id: p.hero.id,
              code: p.hero.code,
              name: p.hero.display_name,
              displayName: p.hero.display_name,
              avatarUrl: p.hero.art_url,
              artUrl: p.hero.art_url,
              powerCode: p.hero.power_code,
              powerLabel: p.hero.power_label,
            }
          : null,
      })),
      rounds: match.rounds.map((r) => ({
        id: r.id,
        number: r.number,
        roundType: r.round_type,
        phase: r.phase,
        deadlineAt: r.deadline_at,
        buzzWinnerId: r.buzz_winner_id,
        answersCount: r.answers.length,
        shootoutsCount: r.shootouts.length,
      })),
      createdAt: match.created_at,
      updatedAt: match.updated_at,
    };

    return {
      success: true,
      data: formatted,
      ...formatted,
    };
  }

  async getEligibilityConfig(adminId: string) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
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

    let config = await this.prisma.gameEligibilityConfig.findUnique({
      where: { school_id: admin.school_id },
    });

    if (!config) {
      config = await this.prisma.gameEligibilityConfig.create({
        data: {
          school_id: admin.school_id,
          required_stories: 2,
          required_chapters: 6,
          min_quiz_percent: 70,
        },
      });
    }

    const formatted = {
      schoolId: config.school_id,
      requiredStories: config.required_stories,
      requiredChapters: config.required_chapters,
      minQuizPercent: config.min_quiz_percent,
      required_stories: config.required_stories,
      required_chapters: config.required_chapters,
      min_quiz_percent: config.min_quiz_percent,
      createdAt: config.created_at,
      updatedAt: config.updated_at,
    };

    return {
      success: true,
      data: formatted,
      ...formatted,
    };
  }

  async updateEligibilityConfig(
    adminId: string,
    dto: UpdateEligibilityConfigDto,
  ) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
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

    const stories = dto.requiredStories ?? dto.required_stories;
    const chapters = dto.requiredChapters ?? dto.required_chapters;
    const quiz = dto.minQuizPercent ?? dto.min_quiz_percent;

    if (
      (stories !== undefined &&
        (typeof stories !== 'number' ||
          stories < 0 ||
          !Number.isInteger(stories))) ||
      (chapters !== undefined &&
        (typeof chapters !== 'number' ||
          chapters < 0 ||
          !Number.isInteger(chapters))) ||
      (quiz !== undefined &&
        (typeof quiz !== 'number' || quiz < 0 || !Number.isInteger(quiz)))
    ) {
      throw new HttpException(
        'Config values must be non-negative integers',
        HttpStatus.BAD_REQUEST,
      );
    }

    const config = await this.prisma.gameEligibilityConfig.upsert({
      where: { school_id: admin.school_id },
      create: {
        school_id: admin.school_id,
        required_stories: stories ?? 2,
        required_chapters: chapters ?? 6,
        min_quiz_percent: quiz ?? 70,
      },
      update: {
        ...(stories !== undefined && { required_stories: stories }),
        ...(chapters !== undefined && { required_chapters: chapters }),
        ...(quiz !== undefined && { min_quiz_percent: quiz }),
      },
    });

    const formatted = {
      schoolId: config.school_id,
      requiredStories: config.required_stories,
      requiredChapters: config.required_chapters,
      minQuizPercent: config.min_quiz_percent,
      required_stories: config.required_stories,
      required_chapters: config.required_chapters,
      min_quiz_percent: config.min_quiz_percent,
      createdAt: config.created_at,
      updatedAt: config.updated_at,
    };

    return {
      success: true,
      data: formatted,
      ...formatted,
    };
  }
}
