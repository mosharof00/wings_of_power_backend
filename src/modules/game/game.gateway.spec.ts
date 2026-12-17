import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import {
  MatchMode,
  MatchPhase,
  Role,
  TicketStatus,
  UserStatus,
} from 'prisma/generated/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ProgressService } from '../progress/progress.service';
import { GameGateway } from './game.gateway';
import { MatchmakingService } from './matchmaking.service';
import { QueueService } from './queue.service';

describe('GameGateway', () => {
  let gateway: GameGateway;
  let prisma: any;
  let jwtService: any;
  let progressService: any;
  let queueService: QueueService;
  let matchmakingService: any;
  let mockServer: any;

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn(),
      },
      gameMatch: {
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn(),
      },
      gameParticipant: {
        create: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      gameAnswer: { findFirst: jest.fn() },
      gameTeam: { findMany: jest.fn().mockResolvedValue([]) },
      gameRound: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      matchmakingTicket: {
        create: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    jwtService = {
      verify: jest.fn(),
    };

    progressService = {
      eligibilityFor: jest.fn(),
    };

    matchmakingService = {
      getRequiredPlayerCount: jest.fn((mode) =>
        mode === MatchMode.ONE_V_ONE ? 2 : 10,
      ),
      tryMatch: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GameGateway,
        QueueService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwtService },
        { provide: ProgressService, useValue: progressService },
        { provide: MatchmakingService, useValue: matchmakingService },
      ],
    }).compile();

    gateway = module.get<GameGateway>(GameGateway);
    queueService = module.get<QueueService>(QueueService);

    mockServer = {
      to: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnValue({
        socketsJoin: jest.fn(),
        socketsLeave: jest.fn(),
      }),
      emit: jest.fn(),
    };
    gateway.server = mockServer as any;
  });

  afterEach(() => {
    gateway.onModuleDestroy();
    queueService.clear();
    jest.clearAllMocks();
  });

  describe('Authentication & Connection', () => {
    it('invalid token is rejected (missing token)', async () => {
      const mockClient: any = {
        handshake: { auth: {}, headers: {} },
        disconnect: jest.fn(),
        join: jest.fn(),
      };

      await gateway.handleConnection(mockClient);

      expect(mockClient.disconnect).toHaveBeenCalledWith(true);
      expect(mockClient.join).not.toHaveBeenCalled();
    });

    it('invalid token is rejected (jwt verify fails)', async () => {
      const mockClient: any = {
        handshake: { auth: { token: 'bad-token' } },
        disconnect: jest.fn(),
        join: jest.fn(),
      };
      jwtService.verify.mockImplementation(() => {
        throw new Error('Invalid token');
      });

      await gateway.handleConnection(mockClient);

      expect(mockClient.disconnect).toHaveBeenCalledWith(true);
      expect(mockClient.join).not.toHaveBeenCalled();
    });

    it('invalid token is rejected (user is not ACTIVE student)', async () => {
      const mockClient: any = {
        handshake: { auth: { token: 'valid-token' } },
        disconnect: jest.fn(),
        join: jest.fn(),
      };
      jwtService.verify.mockReturnValue({ sub: 'student-pending' });
      prisma.user.findUnique.mockResolvedValue({
        id: 'student-pending',
        role: Role.STUDENT,
        status: UserStatus.PENDING,
      });

      await gateway.handleConnection(mockClient);

      expect(mockClient.disconnect).toHaveBeenCalledWith(true);
      expect(mockClient.join).not.toHaveBeenCalled();
    });

    it('invalid token is rejected (user is TEACHER, not student)', async () => {
      const mockClient: any = {
        handshake: { auth: { token: 'teacher-token' } },
        disconnect: jest.fn(),
        join: jest.fn(),
      };
      jwtService.verify.mockReturnValue({ sub: 'teacher-1' });
      prisma.user.findUnique.mockResolvedValue({
        id: 'teacher-1',
        role: Role.TEACHER,
        status: UserStatus.ACTIVE,
      });

      await gateway.handleConnection(mockClient);

      expect(mockClient.disconnect).toHaveBeenCalledWith(true);
      expect(mockClient.join).not.toHaveBeenCalled();
    });

    it('valid token with ACTIVE student connects and joins user room', async () => {
      const mockClient: any = {
        handshake: { auth: { token: 'good-token' } },
        disconnect: jest.fn(),
        join: jest.fn(),
        data: {},
      };
      jwtService.verify.mockReturnValue({ sub: 'student-active' });
      prisma.user.findUnique.mockResolvedValue({
        id: 'student-active',
        role: Role.STUDENT,
        status: UserStatus.ACTIVE,
        school_id: 'school-1',
        nickname: 'Alice',
      });
      prisma.gameParticipant.findFirst.mockResolvedValue(null);

      await gateway.handleConnection(mockClient);

      expect(mockClient.disconnect).not.toHaveBeenCalled();
      expect(mockClient.join).toHaveBeenCalledWith('user:student-active');
      expect(mockClient.data.userId).toBe('student-active');
    });
  });

  describe('boot cancel (onModuleInit)', () => {
    it('boot cancel marks an old PLAYING row CANCELLED (call the init method directly)', async () => {
      prisma.gameMatch.updateMany.mockResolvedValue({ count: 3 });

      await gateway.onModuleInit();

      expect(prisma.gameMatch.updateMany).toHaveBeenCalledWith({
        where: {
          phase: {
            notIn: [MatchPhase.FINISHED, MatchPhase.CANCELLED],
          },
        },
        data: {
          phase: MatchPhase.CANCELLED,
        },
      });
    });

    it('cancelStaleMatches method directly updates stale matches', async () => {
      prisma.gameMatch.updateMany.mockResolvedValue({ count: 2 });

      const count = await gateway.cancelStaleMatches();

      expect(count).toBe(2);
      expect(prisma.gameMatch.updateMany).toHaveBeenCalledWith({
        where: {
          phase: {
            notIn: [MatchPhase.FINISHED, MatchPhase.CANCELLED],
          },
        },
        data: {
          phase: MatchPhase.CANCELLED,
        },
      });
    });
  });

  describe('Leave match (match:leave)', () => {
    it('leave emits peer-left and leaves phase unchanged', async () => {
      const mockClient: any = {
        data: { userId: 'student-leaving' },
        leave: jest.fn(),
      };

      prisma.gameParticipant.findFirst.mockResolvedValue({
        id: 'participant-1',
        match_id: 'match-xyz',
        user_id: 'student-leaving',
        left_at: null,
        user: {
          id: 'student-leaving',
          nickname: 'Speedy',
        },
        match: {
          id: 'match-xyz',
          phase: MatchPhase.PLAYING,
        },
      });

      prisma.gameParticipant.update.mockResolvedValue({
        id: 'participant-1',
        left_at: new Date(),
        is_connected: false,
      });

      await gateway.handleLeave(mockClient, { matchId: 'match-xyz' });

      // Marks participant left
      expect(prisma.gameParticipant.update).toHaveBeenCalledWith({
        where: { id: 'participant-1' },
        data: {
          left_at: expect.any(Date),
          is_connected: false,
        },
      });

      // Does NOT update gameMatch phase!
      expect(prisma.gameMatch.update).not.toHaveBeenCalled();
      expect(prisma.gameMatch.updateMany).not.toHaveBeenCalled();

      // Socket leaves match room
      expect(mockClient.leave).toHaveBeenCalledWith('match:match-xyz');

      // Emits match:peer_left to match room
      expect(mockServer.to).toHaveBeenCalledWith('match:match-xyz');
      expect(mockServer.emit).toHaveBeenCalledWith('match:peer_left', {
        userId: 'student-leaving',
        nickname: 'Speedy',
        reason: 'LEFT',
      });
    });

    it('the REST path (leaveMatchFor) moves every socket out of the room', async () => {
      prisma.gameParticipant.findFirst.mockResolvedValue({
        id: 'participant-1',
        match_id: 'match-xyz',
        user_id: 'student-leaving',
        left_at: null,
        user: { id: 'student-leaving', nickname: 'Speedy' },
        match: { id: 'match-xyz', phase: MatchPhase.PLAYING },
      });

      await expect(
        gateway.leaveMatchFor('student-leaving', 'match-xyz'),
      ).resolves.toBe(true);

      expect(mockServer.in).toHaveBeenCalledWith('user:student-leaving');
      expect(
        mockServer.in.mock.results[0].value.socketsLeave,
      ).toHaveBeenCalledWith('match:match-xyz');
      expect(mockServer.emit).toHaveBeenCalledWith(
        'match:peer_left',
        expect.objectContaining({ reason: 'LEFT' }),
      );
    });

    it('a second leave changes nothing and sends nothing', async () => {
      prisma.gameParticipant.findFirst.mockResolvedValue({
        id: 'participant-1',
        match_id: 'match-xyz',
        user_id: 'student-leaving',
        left_at: new Date(),
        user: { id: 'student-leaving', nickname: 'Speedy' },
        match: { id: 'match-xyz', phase: MatchPhase.PLAYING },
      });

      await expect(
        gateway.leaveMatchFor('student-leaving', 'match-xyz'),
      ).resolves.toBe(true);

      expect(prisma.gameParticipant.update).not.toHaveBeenCalled();
      expect(mockServer.emit).not.toHaveBeenCalled();
    });
  });

  describe('Snapshot & Reconnect (match:snapshot)', () => {
    it('snapshot for a non-participant is MATCH_GONE', async () => {
      const mockClient: any = {
        data: { userId: 'intruder-user' },
        emit: jest.fn(),
        join: jest.fn(),
      };

      prisma.gameMatch.findUnique.mockResolvedValue({
        id: 'match-abc',
        phase: MatchPhase.PLAYING,
        teams: [],
        participants: [
          {
            id: 'part-1',
            user_id: 'other-user',
            left_at: null,
          },
        ],
        rounds: [],
      });

      const result = await gateway.handleSnapshot(mockClient, {
        matchId: 'match-abc',
      });

      expect(result).toEqual(
        expect.objectContaining({
          code: 'MATCH_GONE',
        }),
      );
      expect(mockClient.emit).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({ code: 'MATCH_GONE' }),
      );
      expect(mockClient.join).not.toHaveBeenCalled();
    });

    it('snapshot for participant who left permanently is MATCH_GONE', async () => {
      const mockClient: any = {
        data: { userId: 'left-user' },
        emit: jest.fn(),
        join: jest.fn(),
      };

      prisma.gameMatch.findUnique.mockResolvedValue({
        id: 'match-abc',
        phase: MatchPhase.PLAYING,
        teams: [],
        participants: [
          {
            id: 'part-left',
            user_id: 'left-user',
            left_at: new Date(),
          },
        ],
        rounds: [],
      });

      const result = await gateway.handleSnapshot(mockClient, {
        matchId: 'match-abc',
      });

      expect(result).toEqual(
        expect.objectContaining({
          code: 'MATCH_GONE',
        }),
      );
      expect(mockClient.emit).toHaveBeenCalledWith(
        'error',
        expect.objectContaining({ code: 'MATCH_GONE' }),
      );
    });

    it('snapshot for active participant returns full snapshot and marks is_connected', async () => {
      const mockClient: any = {
        data: { userId: 'active-user' },
        emit: jest.fn(),
        join: jest.fn(),
      };

      const mockMatch = {
        id: 'match-live',
        phase: MatchPhase.PLAYING,
        teams: [
          {
            id: 'team-1',
            label: 'Team A',
            score_xp: 4,
            score_kindness: 50,
            score_baskets: 2,
          },
        ],
        participants: [
          {
            id: 'part-active',
            team_id: 'team-1',
            user_id: 'active-user',
            left_at: null,
            hero_id: 'hero-1',
            jersey_number: 1,
            is_connected: false,
            power_used: false,
            user: {
              id: 'active-user',
              nickname: 'Ace',
              avatar_url: 'ace.png',
            },
          },
        ],
        rounds: [
          {
            id: 'round-1',
            round_type: 'Q1_WARMUP',
            phase: 'ANSWER',
            deadline_at: new Date('2026-11-02T10:00:10Z'),
            number: 1,
          },
        ],
      };

      prisma.gameMatch.findUnique.mockResolvedValue(mockMatch);
      prisma.gameParticipant.update.mockResolvedValue({});

      const result = await gateway.handleSnapshot(mockClient, {
        matchId: 'match-live',
      });

      expect(result.code).toBeUndefined();
      expect(result.matchId).toBe('match-live');
      expect(result.phase).toBe(MatchPhase.PLAYING);
      expect(result.serverNow).toBeDefined();
      expect(result.teams).toHaveLength(1);
      expect(result.teams[0].members).toHaveLength(1);
      expect(result.you).toEqual({
        participantId: 'part-active',
        canBuzz: false,
        powerUsed: false,
        heroId: 'hero-1',
        jerseyNumber: 1,
      });

      expect(prisma.gameParticipant.update).toHaveBeenCalledWith({
        where: { id: 'part-active' },
        data: { is_connected: true },
      });
      expect(mockClient.join).toHaveBeenCalledWith('match:match-live');
      expect(mockClient.emit).toHaveBeenCalledWith('match:snapshot', result);
    });
  });

  describe('Queue Handling', () => {
    it('ineligible student emits queue:error INELIGIBLE', async () => {
      const mockClient: any = {
        data: {
          user: { id: 'student-ineligible' },
        },
        emit: jest.fn(),
      };

      progressService.eligibilityFor.mockResolvedValue({ eligible: false });

      await gateway.handleQueueJoin(mockClient, { mode: MatchMode.ONE_V_ONE });

      expect(mockClient.emit).toHaveBeenCalledWith('queue:error', {
        code: 'INELIGIBLE',
        message: 'Student is not eligible for game show',
      });
      expect(queueService.getQueue(MatchMode.ONE_V_ONE)).toHaveLength(0);
    });

    it('already queued student emits queue:error ALREADY_QUEUED', async () => {
      const mockClient: any = {
        data: {
          user: { id: 'student-queued', school_id: 'school-1' },
        },
        emit: jest.fn(),
      };

      progressService.eligibilityFor.mockResolvedValue({ eligible: true });
      prisma.matchmakingTicket.findFirst.mockResolvedValue({
        mode: MatchMode.FIVE_V_FIVE,
        id: 'ticket-existing',
        status: TicketStatus.WAITING,
      });

      await gateway.handleQueueJoin(mockClient, { mode: MatchMode.ONE_V_ONE });

      expect(mockClient.emit).toHaveBeenCalledWith('queue:error', {
        code: 'ALREADY_QUEUED',
        message: 'Leave your current waiting room before joining another.',
      });
      expect(queueService.getQueue(MatchMode.ONE_V_ONE)).toHaveLength(0);
    });

    it('eligible student joins queue, updates ticket, and broadcasts queue:update', async () => {
      const mockClient: any = {
        data: {
          user: {
            id: 'student-eligible',
            school_id: 'school-1',
            nickname: 'Bob',
            avatar_url: 'bob.png',
          },
        },
        join: jest.fn(),
        emit: jest.fn(),
      };

      progressService.eligibilityFor.mockResolvedValue({ eligible: true });
      prisma.matchmakingTicket.findFirst.mockResolvedValue(null);
      prisma.matchmakingTicket.create.mockResolvedValue({
        id: 'ticket-new',
        user_id: 'student-eligible',
        status: TicketStatus.WAITING,
      });
      matchmakingService.tryMatch.mockResolvedValue(null);

      await gateway.onModuleInit();
      await gateway.handleQueueJoin(mockClient, { mode: MatchMode.ONE_V_ONE });

      expect(prisma.matchmakingTicket.create).toHaveBeenCalledWith({
        data: {
          user_id: 'student-eligible',
          mode: MatchMode.ONE_V_ONE,
          status: TicketStatus.WAITING,
        },
      });

      expect(mockClient.join).toHaveBeenCalledWith('queue:ONE_V_ONE:school-1:');
      expect(mockServer.to).toHaveBeenCalledWith('queue:ONE_V_ONE:school-1:');
      expect(mockServer.emit).toHaveBeenCalledWith('queue:update', {
        mode: MatchMode.ONE_V_ONE,
        filled: 1,
        required: 2,
        players: [
          {
            userId: 'student-eligible',
            nickname: 'Bob',
            avatarUrl: 'bob.png',
          },
        ],
      });
    });

    it('queue:cancel cancels active tickets and broadcasts queue:update', async () => {
      const mockClient: any = {
        data: { userId: 'student-cancelling' },
        rooms: new Set(['queue:ONE_V_ONE:school-1:']),
        leave: jest.fn(),
      };

      queueService.enqueue({
        ticketId: 't-cancel',
        userId: 'student-cancelling',
        schoolId: 'school-1',
        mode: MatchMode.ONE_V_ONE,
      });

      prisma.matchmakingTicket.updateMany.mockResolvedValue({ count: 1 });

      await gateway.handleQueueCancel(mockClient);

      expect(prisma.matchmakingTicket.updateMany).toHaveBeenCalledWith({
        where: { user_id: 'student-cancelling', status: TicketStatus.WAITING },
        data: { status: TicketStatus.CANCELLED },
      });

      expect(queueService.isQueued('student-cancelling')).toBe(false);
      expect(mockClient.leave).toHaveBeenCalledWith(
        'queue:ONE_V_ONE:school-1:',
      );
    });
  });

  describe('Countdown and Phase Transition', () => {
    it('startCountdown emits match:countdown and advances to PLAYING', async () => {
      prisma.gameMatch.updateMany.mockResolvedValue({ count: 1 });

      await gateway.startCountdown('match-countdown-test', 50);

      expect(mockServer.to).toHaveBeenCalledWith('match:match-countdown-test');
      expect(mockServer.emit).toHaveBeenCalledWith('match:countdown', {
        matchId: 'match-countdown-test',
        deadlineAt: expect.any(String),
        value: 3,
      });

      // Wait for timer (50ms)
      await new Promise((resolve) => setTimeout(resolve, 80));

      expect(prisma.gameMatch.updateMany).toHaveBeenCalledWith({
        where: { id: 'match-countdown-test', phase: MatchPhase.COUNTDOWN },
        data: {
          phase: MatchPhase.PLAYING,
          started_at: expect.any(Date),
        },
      });

      expect(mockServer.emit).toHaveBeenCalledWith('match:phase', {
        matchId: 'match-countdown-test',
        phase: MatchPhase.PLAYING,
      });
    });
  });

  describe('Player intro (D73, T-BE-GAME-013)', () => {
    const seat = (userId: string, jersey: number | null, nickname: string) => ({
      user_id: userId,
      jersey_number: jersey,
      user: { nickname },
    });
    const emitted = (event: string) =>
      mockServer.emit.mock.calls.filter((call: any[]) => call[0] === event);

    beforeEach(() => {
      prisma.gameParticipant.findMany = jest.fn();
      jest.spyOn(gateway, 'startCountdown').mockResolvedValue(undefined);
    });

    it('sends one match:intro in jersey order, humans only, then the countdown', async () => {
      prisma.gameParticipant.findMany.mockResolvedValue([
        seat('u-casey', 2, 'Casey'),
        seat('u-alex', 1, 'Alex'),
      ]);

      await gateway.startIntro('m-1v1', 40);

      expect(prisma.gameParticipant.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            match_id: 'm-1v1',
            is_bot: false,
            left_at: null,
          }),
        }),
      );
      const intros = emitted('match:intro');
      expect(intros).toHaveLength(1);
      const payload = intros[0][1];
      expect(payload.order).toEqual([
        { userId: 'u-alex', nickname: 'Alex', jerseyNumber: 1 },
        { userId: 'u-casey', nickname: 'Casey', jerseyNumber: 2 },
      ]);
      expect(payload.cardMs).toBe(40);
      expect(
        Date.parse(payload.deadlineAt) - Date.parse(payload.serverNow),
      ).toBeGreaterThanOrEqual(70);
      expect(gateway.startCountdown).not.toHaveBeenCalled();

      await new Promise((resolve) => setTimeout(resolve, 110));
      expect(gateway.startCountdown).toHaveBeenCalledTimes(1);
      expect(gateway.startCountdown).toHaveBeenCalledWith('m-1v1');
    });

    it('a 10-player match introduces numbers 1-10 once each', async () => {
      prisma.gameParticipant.findMany.mockResolvedValue(
        [7, 3, 10, 1, 5, 2, 9, 4, 8, 6].map((n) => seat(`u-${n}`, n, `P${n}`)),
      );

      await gateway.startIntro('m-5v5', 1000);

      const order = emitted('match:intro')[0][1].order;
      expect(order.map((o: any) => o.jerseyNumber)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
      gateway.clearTimer('m-5v5');
    });

    it('goes straight to the countdown when there is nobody to introduce', async () => {
      prisma.gameParticipant.findMany.mockResolvedValue([]);

      await gateway.startIntro('m-empty');

      expect(emitted('match:intro')).toHaveLength(0);
      expect(gateway.startCountdown).toHaveBeenCalledWith('m-empty');
    });

    it('a reconnect snapshot gets the same intro only while it is running', async () => {
      prisma.gameParticipant.findMany.mockResolvedValue([
        seat('u-alex', 1, 'Alex'),
      ]);
      await gateway.startIntro('m-rc', 60);
      const sent = emitted('match:intro')[0][1];

      const during = (gateway as any).activePlayerIntro('m-rc');
      expect(during.order).toEqual(sent.order);
      expect(during.deadlineAt).toBe(sent.deadlineAt);

      await new Promise((resolve) => setTimeout(resolve, 90));
      expect((gateway as any).activePlayerIntro('m-rc')).toBeNull();
    });

    it('starting the countdown ends the intro, so it is never replayed', async () => {
      (gateway.startCountdown as jest.Mock).mockRestore();
      prisma.gameParticipant.findMany.mockResolvedValue([
        seat('u-alex', 1, 'Alex'),
      ]);
      await gateway.startIntro('m-cd', 5000);
      expect((gateway as any).activePlayerIntro('m-cd')).not.toBeNull();

      await gateway.startCountdown('m-cd', 5000);

      expect((gateway as any).activePlayerIntro('m-cd')).toBeNull();
      gateway.clearTimer('m-cd');
    });
  });

  describe('Pass, Q4 Vote, and Harmony (T-BE-GAME-012 Gateway Events)', () => {
    it('handlePass transfers answerer, emits buzz_winner and waiting events, and resets timer', async () => {
      const mockClient: any = {
        data: { userId: 'u-passer' },
        emit: jest.fn(),
      };

      prisma.gameParticipant.findFirst.mockResolvedValue({
        id: 'p-passer',
        user_id: 'u-passer',
        team_id: 't1',
      });

      jest.spyOn(gateway.roundService, 'pass').mockResolvedValue({
        roundId: 'r-pass-1',
        participantId: 'p-new',
        userId: 'u-new',
        deadlineAt: '2026-11-03T12:00:10.000Z',
        durationMs: 30000,
        newAnswerer: { id: 'p-new', team_id: 't1' },
        match: {
          id: 'm-1',
          participants: [
            { id: 'p-passer', user_id: 'u-passer', team_id: 't1' },
            { id: 'p-new', user_id: 'u-new', team_id: 't1' },
            { id: 'p-opp', user_id: 'u-opp', team_id: 't2' },
          ],
        },
      } as any);

      const scheduleSpy = jest.spyOn(gateway, 'scheduleRoundTimer');

      await gateway.handlePass(mockClient, { roundId: 'r-pass-1' });

      // Emits round:buzz_winner to match
      expect(mockServer.to).toHaveBeenCalledWith('match:m-1');
      expect(mockServer.emit).toHaveBeenCalledWith('round:buzz_winner', {
        roundId: 'r-pass-1',
        participantId: 'p-new',
        userId: 'u-new',
        deadlineAt: '2026-11-03T12:00:10.000Z',
      });

      // Emits round:waiting with TEAMMATE to u-passer
      expect(mockServer.to).toHaveBeenCalledWith('user:u-passer');
      expect(mockServer.emit).toHaveBeenCalledWith('round:waiting', {
        roundId: 'r-pass-1',
        reason: 'TEAMMATE',
      });

      // Emits round:waiting with OPPONENT to u-opp
      expect(mockServer.to).toHaveBeenCalledWith('user:u-opp');
      expect(mockServer.emit).toHaveBeenCalledWith('round:waiting', {
        roundId: 'r-pass-1',
        reason: 'OPPONENT',
      });

      // Resets answer timer
      // D71: the pass window is the match's answerSeconds
      expect(scheduleSpy).toHaveBeenCalledWith('m-1', 'r-pass-1', 30000);
    });

    it('handleVote emits round:vote_update and triggers early resolve when allVoted is true', async () => {
      const mockClient: any = {
        data: { userId: 'u-voter' },
        emit: jest.fn(),
      };

      prisma.gameParticipant.findFirst.mockResolvedValue({
        id: 'p-voter',
        user_id: 'u-voter',
        team_id: 't1',
      });

      jest.spyOn(gateway.roundService, 'recordVote').mockResolvedValue({
        roundId: 'r-vote-1',
        submittedCount: 3,
        teamSize: 3,
        allVoted: true,
      });

      prisma.gameRound.findUnique.mockResolvedValue({
        id: 'r-vote-1',
        match_id: 'm-vote',
        phase: 'VOTE',
      });

      const resolveSpy = jest
        .spyOn(gateway, 'resolveVoteAndAdvance')
        .mockResolvedValue();

      await gateway.handleVote(mockClient, {
        roundId: 'r-vote-1',
        optionIndex: 0,
      });

      expect(mockServer.to).toHaveBeenCalledWith('match:m-vote');
      expect(mockServer.emit).toHaveBeenCalledWith('round:vote_update', {
        roundId: 'r-vote-1',
        submittedCount: 3,
        teamSize: 3,
      });

      expect(resolveSpy).toHaveBeenCalledWith('m-vote', 'r-vote-1');
    });

    it('handleHelpRequest echoes prompt and options to connected teammates', async () => {
      const mockClient: any = {
        data: { userId: 'u-ans' },
        emit: jest.fn(),
      };

      prisma.gameParticipant.findFirst.mockResolvedValue({
        id: 'p-ans',
        user_id: 'u-ans',
      });

      jest.spyOn(gateway.roundService, 'requestHelp').mockResolvedValue({
        roundId: 'r-help-1',
        prompt: 'Trivia prompt',
        options: ['A', 'B', 'C', 'D'],
        connectedTeammates: [{ id: 'p-team1', user_id: 'u-team1' }] as any,
      });

      await gateway.handleHelpRequest(mockClient, { roundId: 'r-help-1' });

      expect(mockServer.to).toHaveBeenCalledWith('user:u-team1');
      expect(mockServer.emit).toHaveBeenCalledWith('power:help_request', {
        roundId: 'r-help-1',
        prompt: 'Trivia prompt',
        options: ['A', 'B', 'C', 'D'],
      });
    });

    it('handleHelpSuggest relays optionIndex to answerer', async () => {
      const mockClient: any = {
        data: { userId: 'u-suggest' },
        emit: jest.fn(),
      };

      jest.spyOn(gateway.roundService, 'suggestHelp').mockResolvedValue({
        roundId: 'r-sug-1',
        fromUserId: 'u-suggest',
        forUserId: 'u-ans',
        optionIndex: 2,
      });

      await gateway.handleHelpSuggest(mockClient, {
        roundId: 'r-sug-1',
        forUserId: 'u-ans',
        optionIndex: 2,
      });

      expect(mockServer.to).toHaveBeenCalledWith('user:u-ans');
      expect(mockServer.emit).toHaveBeenCalledWith('power:help_suggest', {
        roundId: 'r-sug-1',
        fromUserId: 'u-suggest',
        optionIndex: 2,
      });
    });
  });

  describe('match end badges (D70)', () => {
    let badgesService: { evaluate: jest.Mock };
    let events: string[];

    beforeEach(() => {
      badgesService = { evaluate: jest.fn().mockResolvedValue([]) };
      (gateway as any).badgesService = badgesService;
      events = [];
      mockServer.to = jest.fn((room: string) => ({
        emit: jest.fn((event: string, payload: unknown) => {
          events.push(`${room}|${event}`);
          return payload;
        }),
      }));
      prisma.gameParticipant.findMany = jest
        .fn()
        .mockResolvedValue([{ user_id: 'u-1' }, { user_id: 'u-2' }]);
      (gateway as any).roundService = {
        finishMatch: jest.fn().mockResolvedValue({
          matchId: 'm-1',
          winnerTeamId: null,
        }),
      };
    });

    it('evaluates each human seat once (query excludes bots) after match:finished', async () => {
      await (gateway as any).finishAbandonedMatch('m-1', 'team-a');

      expect(prisma.gameParticipant.findMany).toHaveBeenCalledWith({
        where: { match_id: 'm-1', is_bot: false, user_id: { not: null } },
        select: { user_id: true },
      });
      expect(badgesService.evaluate).toHaveBeenCalledTimes(2);
      expect(badgesService.evaluate).toHaveBeenCalledWith('u-1', {
        source: 'GAME',
        matchId: 'm-1',
      });
      expect(events[0]).toBe('match:m-1|match:finished');
    });

    it('sends badge:earned only to the earning user, after match:finished', async () => {
      badgesService.evaluate.mockImplementation(async (userId: string) =>
        userId === 'u-2'
          ? [{ id: 'b-1', code: 'SPEAK_UP', title: 'Speak Up', art_url: null }]
          : [],
      );

      await (gateway as any).finishAbandonedMatch('m-1', 'team-a');

      expect(events).toEqual([
        'match:m-1|match:finished',
        'user:u-2|badge:earned',
      ]);
    });

    it('a failing badge check does not stop match:finished or other players', async () => {
      badgesService.evaluate
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce([]);

      await expect(
        (gateway as any).finishAbandonedMatch('m-1', 'team-a'),
      ).resolves.toBeUndefined();

      expect(events).toContain('match:m-1|match:finished');
      expect(badgesService.evaluate).toHaveBeenCalledTimes(2);
    });

    it('a CANCELLED (empty) match runs no badge check', async () => {
      prisma.gameMatch.updateMany.mockResolvedValue({ count: 1 });

      await (gateway as any).finishAbandonedMatch('m-1', 'empty');

      expect((gateway as any).roundService.finishMatch).not.toHaveBeenCalled();
      expect(badgesService.evaluate).not.toHaveBeenCalled();
      expect(events).not.toContain('match:m-1|match:finished');
    });
  });

  describe('practice bot timing (D71)', () => {
    it('buzzes at 70% of the buzz window and 30% of the steal window', async () => {
      prisma.gameParticipant.findFirst.mockResolvedValue({ id: 'bot-1' });
      jest.spyOn(gateway.roundService, 'getMatchTimers').mockResolvedValue({
        buzzSeconds: 30,
        answerSeconds: 30,
        stealSeconds: 20,
        defenseSeconds: 150,
        finalVoteSeconds: 45,
        shootoutSeconds: 60,
      });
      const timerSpy = jest
        .spyOn(gateway as any, 'setBotTimer')
        .mockImplementation(() => undefined);

      await (gateway as any).scheduleBotBuzz('m-1', 'r-1');
      await (gateway as any).scheduleBotBuzz('m-1', 'r-1', 'team-b');

      expect(timerSpy.mock.calls[0][2]).toBe(21000);
      expect(timerSpy.mock.calls[1][2]).toBe(6000);
    });
  });
  describe('Live-game gaps (D74, T-BE-043)', () => {
    let events: { room: string; event: string; payload: any }[];

    beforeEach(() => {
      events = [];
      mockServer.to = jest.fn((room: string) => ({
        emit: jest.fn((event: string, payload: unknown) => {
          events.push({ room, event, payload });
        }),
      }));
      prisma.gameAnswer.findMany = jest.fn();
      prisma.gameParticipant.findMany = jest.fn();
    });

    it('grace expiry tells the others once that the seat dropped', async () => {
      prisma.gameParticipant.findFirst.mockResolvedValue({
        id: 'p-1',
        match_id: 'm-1',
        user: { nickname: 'Alex' },
        match: { phase: MatchPhase.PLAYING },
      });
      prisma.gameParticipant.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      await (gateway as any).markDisconnected('u-1');
      await (gateway as any).markDisconnected('u-1');

      expect(prisma.gameParticipant.updateMany).toHaveBeenCalledWith({
        where: { id: 'p-1', is_connected: true },
        data: { is_connected: false },
      });
      expect(events).toEqual([
        {
          room: 'match:m-1',
          event: 'match:peer_left',
          payload: { userId: 'u-1', nickname: 'Alex', reason: 'DISCONNECTED' },
        },
      ]);
    });

    it('a buzz winner who runs out of time gets a visible miss, then the steal opens', async () => {
      prisma.gameRound.findUnique.mockResolvedValue({
        id: 'r-1',
        phase: 'ANSWER',
        round_type: 'Q1_WARMUP',
        deadline_at: new Date(Date.now() - 1000),
        buzz_winner: { id: 'p-1', team_id: 't-a' },
      });
      const miss = { roundId: 'r-1', correct: false, timedOut: true };
      jest
        .spyOn(gateway.roundService, 'recordAnswerTimeout')
        .mockResolvedValue(miss as any);
      const steal = jest
        .spyOn(gateway as any, 'openSteal')
        .mockImplementation(async () => {
          events.push({ room: '-', event: 'steal', payload: null });
        });

      await gateway.handleRoundTimeout('m-1', 'r-1');

      expect(gateway.roundService.recordAnswerTimeout).toHaveBeenCalledWith(
        'r-1',
        'p-1',
      );
      expect(steal).toHaveBeenCalledWith('m-1', 'r-1', 't-a');
      expect(events.map((e) => e.event)).toEqual([
        'round:answer_result',
        'steal',
      ]);
      expect(events[0].payload).toBe(miss);
    });

    it('a timed-out shot is sent and saved as a miss; nothing happens if the swipe won', async () => {
      prisma.gameRound.findUnique.mockResolvedValue({
        id: 'r-1',
        phase: 'SHOOTOUT',
        deadline_at: new Date(Date.now() - 1000),
        buzz_winner: { id: 'p-1', team_id: 't-a' },
      });
      const timeout = jest
        .spyOn(gateway.roundService, 'timeoutShootout')
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ made: false, xp: 0, teamScores: {} });
      const finish = jest
        .spyOn(gateway as any, 'finishQuestion')
        .mockResolvedValue(undefined);

      await gateway.handleRoundTimeout('m-1', 'r-1');
      expect(events).toEqual([]);
      expect(finish).not.toHaveBeenCalled();

      await gateway.handleRoundTimeout('m-1', 'r-1');
      expect(timeout).toHaveBeenCalledTimes(2);
      expect(events).toEqual([
        {
          room: 'match:m-1',
          event: 'shootout:result',
          payload: { made: false, xp: 0, teamScores: {} },
        },
      ]);
      expect(finish).toHaveBeenCalledWith('m-1', 'r-1', 1400);
    });

    describe('Q2 Defense', () => {
      const humans = [
        { id: 'p-1', user_id: 'u-1', team_id: 't-a', is_connected: true },
        { id: 'p-2', user_id: 'u-2', team_id: 't-b', is_connected: true },
      ];
      let shootout: jest.SpyInstance;

      beforeEach(() => {
        prisma.gameParticipant.findMany.mockResolvedValue(humans);
        prisma.gameParticipant.findFirst.mockResolvedValue(null); // no bot
        jest
          .spyOn(gateway.roundService, 'getDefenseKindness')
          .mockResolvedValue(new Map([['u-1', 50]]));
        jest.spyOn(gateway.roundService, 'getTeamScores').mockResolvedValue({});
        shootout = jest
          .spyOn(gateway as any, 'openShootout')
          .mockResolvedValue(undefined);
      });

      it('the first submitter only gets round:waiting; nobody sees a result yet', async () => {
        prisma.gameAnswer.findMany.mockResolvedValue([
          { participant_id: 'p-1', is_correct: true },
        ]);

        await (gateway as any).handleDefenseProgress(
          'm-1',
          'r-1',
          false,
          'p-1',
        );

        expect(events).toEqual([
          {
            room: 'user:u-1',
            event: 'round:waiting',
            payload: { roundId: 'r-1', reason: 'OPPONENT' },
          },
        ]);
        expect(shootout).not.toHaveBeenCalled();
      });

      it('says TEAMMATE while a teammate is still writing', async () => {
        prisma.gameParticipant.findMany.mockResolvedValue([
          ...humans,
          { id: 'p-3', user_id: 'u-3', team_id: 't-a', is_connected: true },
        ]);
        prisma.gameAnswer.findMany.mockResolvedValue([
          { participant_id: 'p-1', is_correct: true },
          { participant_id: 'p-2', is_correct: true },
        ]);

        await (gateway as any).handleDefenseProgress(
          'm-1',
          'r-1',
          false,
          'p-1',
        );

        expect(events[0].payload.reason).toBe('TEAMMATE');
      });

      it('once everyone is done, each submitter gets only their own result', async () => {
        prisma.gameAnswer.findMany.mockResolvedValue([
          { participant_id: 'p-1', is_correct: true },
          { participant_id: 'p-2', is_correct: false },
        ]);

        await (gateway as any).handleDefenseProgress(
          'm-1',
          'r-1',
          false,
          'p-2',
        );

        expect(events.every((e) => e.room.startsWith('user:'))).toBe(true);
        expect(events).toEqual([
          {
            room: 'user:u-1',
            event: 'round:answer_result',
            payload: {
              roundId: 'r-1',
              userId: 'u-1',
              participantId: 'p-1',
              correct: true,
              scores: {},
              kindnessDelta: 50,
            },
          },
          {
            room: 'user:u-2',
            event: 'round:answer_result',
            payload: {
              roundId: 'r-1',
              userId: 'u-2',
              participantId: 'p-2',
              correct: false,
              scores: {},
              kindnessDelta: 0,
            },
          },
        ]);
        expect(JSON.stringify(events)).not.toContain('free_text');
        expect(shootout).toHaveBeenCalledWith('m-1', 'r-1', 'p-1');
      });

      it('the practice bot answers when the human finishes first, and never shoots', async () => {
        prisma.gameParticipant.findMany.mockResolvedValue([humans[0]]);
        prisma.gameParticipant.findFirst.mockResolvedValue({ id: 'bot-1' });
        prisma.gameAnswer.findFirst.mockResolvedValue(null);
        prisma.gameAnswer.findMany
          .mockResolvedValueOnce([{ participant_id: 'p-1', is_correct: true }])
          .mockResolvedValueOnce([
            { participant_id: 'p-1', is_correct: true },
            { participant_id: 'bot-1', is_correct: true },
          ]);
        const submit = jest
          .spyOn(gateway.roundService, 'submitQ2Answer')
          .mockResolvedValue({} as any);

        await (gateway as any).handleDefenseProgress(
          'm-1',
          'r-1',
          false,
          'p-1',
        );

        expect(submit).toHaveBeenCalledWith(
          'r-1',
          'bot-1',
          GameGateway.BOT_DEFENSE_ANSWER,
        );
        expect(events.map((e) => e.room)).toEqual(['user:u-1']);
        expect(shootout).toHaveBeenCalledWith('m-1', 'r-1', 'p-1');
      });

      it('opening Q2 schedules the bot answer after 5 s', async () => {
        prisma.gameParticipant.findFirst.mockResolvedValue({ id: 'bot-1' });
        const timer = jest
          .spyOn(gateway as any, 'setBotTimer')
          .mockImplementation(() => undefined);

        await (gateway as any).scheduleBotDefense('m-1', 'r-1');

        expect(timer.mock.calls[0][2]).toBe(5000);
      });
    });
  });
});
