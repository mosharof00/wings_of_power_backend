import { Test, TestingModule } from '@nestjs/testing';
import { MatchMode, MatchPhase, TicketStatus } from 'prisma/generated/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MatchmakingService } from './matchmaking.service';
import { QueueService } from './queue.service';

describe('MatchmakingService', () => {
  let service: MatchmakingService;
  let queueService: QueueService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      $transaction: jest.fn((action: (tx: typeof prisma) => unknown) =>
        action(prisma),
      ),
      user: {
        findMany: jest.fn(),
      },
      gameMatch: {
        create: jest.fn(),
      },
      gameParticipant: {
        create: jest.fn(),
      },
      matchmakingTicket: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MatchmakingService,
        QueueService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<MatchmakingService>(MatchmakingService);
    queueService = module.get<QueueService>(QueueService);
  });

  afterEach(() => {
    queueService.clear();
    jest.clearAllMocks();
  });

  describe('getRequiredPlayerCount', () => {
    it('returns 2 for ONE_V_ONE', () => {
      expect(service.getRequiredPlayerCount(MatchMode.ONE_V_ONE)).toBe(2);
    });

    it('returns 10 for FIVE_V_FIVE', () => {
      expect(service.getRequiredPlayerCount(MatchMode.FIVE_V_FIVE)).toBe(10);
    });

    it('requires two players for a queued SINGLE fixture', () => {
      expect(service.getRequiredPlayerCount(MatchMode.SINGLE)).toBe(2);
    });
  });

  describe('tryMatch', () => {
    it('FIVE_V_FIVE does not start at 9 players', async () => {
      for (let i = 1; i <= 9; i++) {
        queueService.enqueue({
          ticketId: `ticket-${i}`,
          userId: `user-${i}`,
          schoolId: 'school-1',
          mode: MatchMode.FIVE_V_FIVE,
        });
      }

      expect(queueService.getQueue(MatchMode.FIVE_V_FIVE)).toHaveLength(9);

      const result = await service.tryMatch(MatchMode.FIVE_V_FIVE);

      expect(result).toBeNull();
      expect(prisma.gameMatch.create).not.toHaveBeenCalled();
      expect(queueService.getQueue(MatchMode.FIVE_V_FIVE)).toHaveLength(9);
    });

    it('two ONE_V_ONE tickets produce one match and match:found payload with two members', async () => {
      queueService.enqueue({
        ticketId: 't-1',
        userId: 'u-1',
        schoolId: 'school-1',
        mode: MatchMode.ONE_V_ONE,
      });
      queueService.enqueue({
        ticketId: 't-2',
        userId: 'u-2',
        schoolId: 'school-1',
        mode: MatchMode.ONE_V_ONE,
      });

      prisma.user.findMany.mockResolvedValue([
        {
          id: 'u-1',
          nickname: 'Alice',
          avatar_url: 'alice.png',
          selected_hero_id: 'hero-alice',
          school_id: 'school-1',
        },
        {
          id: 'u-2',
          nickname: 'Bob',
          avatar_url: 'bob.png',
          selected_hero_id: 'hero-bob',
          school_id: 'school-1',
        },
      ]);

      const mockMatch = {
        id: 'match-123',
        school_id: 'school-1',
        mode: MatchMode.ONE_V_ONE,
        phase: MatchPhase.COUNTDOWN,
        teams: [
          {
            id: 'team-a-id',
            match_id: 'match-123',
            label: 'Team A',
            score_xp: 0,
            score_kindness: 0,
            score_baskets: 0,
          },
          {
            id: 'team-b-id',
            match_id: 'match-123',
            label: 'Team B',
            score_xp: 0,
            score_kindness: 0,
            score_baskets: 0,
          },
        ],
      };
      prisma.gameMatch.create.mockResolvedValue(mockMatch);
      prisma.gameParticipant.create.mockImplementation((args: any) =>
        Promise.resolve({ id: `part-${args.data.user_id}`, ...args.data }),
      );
      prisma.matchmakingTicket.updateMany.mockResolvedValue({ count: 2 });

      const result = await service.tryMatch(MatchMode.ONE_V_ONE);

      expect(result).not.toBeNull();
      expect(result?.matchId).toBe('match-123');
      expect(result?.mode).toBe(MatchMode.ONE_V_ONE);
      expect(result?.teams).toHaveLength(2);

      const teamA = result?.teams.find((t) => t.label === 'Team A');
      const teamB = result?.teams.find((t) => t.label === 'Team B');
      expect(teamA?.members).toHaveLength(1);
      expect(teamB?.members).toHaveLength(1);

      const allMembers = [...(teamA?.members ?? []), ...(teamB?.members ?? [])];
      expect(allMembers).toHaveLength(2);
      expect(allMembers.map((m) => m.userId).sort()).toEqual(['u-1', 'u-2']);

      // Verifies hero id is mapped from selected_hero_id
      const aliceMember = allMembers.find((m) => m.userId === 'u-1');
      expect(aliceMember?.heroId).toBe('hero-alice');
      const bobMember = allMembers.find((m) => m.userId === 'u-2');
      expect(bobMember?.heroId).toBe('hero-bob');

      // T-BE-040: 1v1 jersey numbers are 1 and 2, not 1 and 1
      const oneVOneNumbers = prisma.gameParticipant.create.mock.calls
        .map((call: any[]) => call[0].data.jersey_number)
        .sort();
      expect(oneVOneNumbers).toEqual([1, 2]);

      // T-BE-042: match:found carries the same numbers as the saved rows
      const savedByUser = new Map(
        prisma.gameParticipant.create.mock.calls.map((call: any[]) => [
          call[0].data.user_id,
          call[0].data.jersey_number,
        ]),
      );
      for (const member of allMembers) {
        expect(member.jerseyNumber).toBe(savedByUser.get(member.userId));
      }
      expect(teamA?.members[0].jerseyNumber).toBe(1);
      expect(teamB?.members[0].jerseyNumber).toBe(2);

      // Check DB calls
      expect(prisma.gameMatch.create).toHaveBeenCalledWith({
        data: {
          school_id: 'school-1',
          mode: MatchMode.ONE_V_ONE,
          phase: MatchPhase.QUEUED,
          teams: {
            create: [
              {
                label: 'Team A',
                score_xp: 0,
                score_kindness: 0,
                score_baskets: 0,
              },
              {
                label: 'Team B',
                score_xp: 0,
                score_kindness: 0,
                score_baskets: 0,
              },
            ],
          },
        },
        include: { teams: true },
      });

      expect(prisma.gameParticipant.create).toHaveBeenCalledTimes(2);
      expect(prisma.matchmakingTicket.updateMany).toHaveBeenCalledWith({
        where: {
          status: TicketStatus.WAITING,
          id: { in: ['t-1', 't-2'] },
        },
        data: {
          status: TicketStatus.MATCHED,
          match_id: 'match-123',
        },
      });

      // Queue is now empty
      expect(queueService.getQueue(MatchMode.ONE_V_ONE)).toHaveLength(0);
    });

    it('FIVE_V_FIVE starts at 10 players and creates 5 members per team', async () => {
      for (let i = 1; i <= 10; i++) {
        queueService.enqueue({
          ticketId: `t-${i}`,
          userId: `u-${i}`,
          schoolId: 'school-1',
          mode: MatchMode.FIVE_V_FIVE,
        });
      }

      prisma.user.findMany.mockResolvedValue(
        Array.from({ length: 10 }, (_, i) => ({
          id: `u-${i + 1}`,
          nickname: `User${i + 1}`,
          avatar_url: null,
          selected_hero_id: `hero-${i + 1}`,
          school_id: 'school-1',
        })),
      );

      prisma.gameMatch.create.mockResolvedValue({
        id: 'match-5v5',
        school_id: 'school-1',
        mode: MatchMode.FIVE_V_FIVE,
        phase: MatchPhase.COUNTDOWN,
        teams: [
          { id: 'team-a-5v5', label: 'Team A' },
          { id: 'team-b-5v5', label: 'Team B' },
        ],
      });
      prisma.gameParticipant.create.mockResolvedValue({});
      prisma.matchmakingTicket.updateMany.mockResolvedValue({ count: 10 });

      const result = await service.tryMatch(MatchMode.FIVE_V_FIVE);

      expect(result).not.toBeNull();
      expect(result?.matchId).toBe('match-5v5');
      expect(result?.teams[0].members).toHaveLength(5);
      expect(result?.teams[1].members).toHaveLength(5);
      expect(queueService.getQueue(MatchMode.FIVE_V_FIVE)).toHaveLength(0);

      // T-BE-040: jersey numbers are unique within the match (1-10)
      const numbers = prisma.gameParticipant.create.mock.calls
        .map((call: any[]) => call[0].data.jersey_number)
        .sort((a: number, b: number) => a - b);
      expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      // T-BE-042: payload numbers match the saved rows, 1-5 then 6-10
      const saved = new Map(
        prisma.gameParticipant.create.mock.calls.map((call: any[]) => [
          call[0].data.user_id,
          call[0].data.jersey_number,
        ]),
      );
      const payloadMembers = result!.teams.flatMap((t) => t.members);
      for (const member of payloadMembers) {
        expect(member.jerseyNumber).toBe(saved.get(member.userId));
      }
      expect(result!.teams[0].members.map((m) => m.jerseyNumber)).toEqual([
        1, 2, 3, 4, 5,
      ]);
      expect(result!.teams[1].members.map((m) => m.jerseyNumber)).toEqual([
        6, 7, 8, 9, 10,
      ]);
    });
  });

  describe('practice jersey numbers (T-BE-040)', () => {
    it('human is #1 and the bot is #2', async () => {
      prisma.gameMatch.create.mockResolvedValue({
        id: 'practice-1',
        teams: [
          { id: 'ta', label: 'Team A' },
          { id: 'tb', label: 'Team B' },
        ],
      });
      prisma.gameParticipant.createMany = jest.fn().mockResolvedValue({});
      prisma.matchmakingTicket.create = jest
        .fn()
        .mockResolvedValue({ id: 'ticket-1' });

      await service.createPractice('u-1', 'school-1', 'hero-1');

      const rows = prisma.gameParticipant.createMany.mock.calls[0][0].data;
      expect(rows.find((r: any) => !r.is_bot).jersey_number).toBe(1);
      expect(rows.find((r: any) => r.is_bot).jersey_number).toBe(2);
    });
  });
});
