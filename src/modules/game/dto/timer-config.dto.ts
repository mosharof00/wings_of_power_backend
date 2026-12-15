import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { AgeGroup } from 'prisma/generated/client';
import { TIMER_RANGES } from '../game-timers';

const r = TIMER_RANGES;

/** PATCH /api/admin/game/timer-config (D71). */
export class UpdateTimerConfigDto {
  @ApiProperty({ enum: AgeGroup, example: AgeGroup.AGE_6_9 })
  @IsEnum(AgeGroup)
  ageGroup: AgeGroup;

  @ApiPropertyOptional({
    example: 30,
    minimum: r.buzzSeconds[0],
    maximum: r.buzzSeconds[1],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(r.buzzSeconds[0])
  @Max(r.buzzSeconds[1])
  buzzSeconds?: number;

  @ApiPropertyOptional({
    example: 30,
    minimum: r.answerSeconds[0],
    maximum: r.answerSeconds[1],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(r.answerSeconds[0])
  @Max(r.answerSeconds[1])
  answerSeconds?: number;

  @ApiPropertyOptional({
    example: 20,
    minimum: r.stealSeconds[0],
    maximum: r.stealSeconds[1],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(r.stealSeconds[0])
  @Max(r.stealSeconds[1])
  stealSeconds?: number;

  @ApiPropertyOptional({
    example: 150,
    minimum: r.defenseSeconds[0],
    maximum: r.defenseSeconds[1],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(r.defenseSeconds[0])
  @Max(r.defenseSeconds[1])
  defenseSeconds?: number;

  @ApiPropertyOptional({
    example: 45,
    minimum: r.finalVoteSeconds[0],
    maximum: r.finalVoteSeconds[1],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(r.finalVoteSeconds[0])
  @Max(r.finalVoteSeconds[1])
  finalVoteSeconds?: number;

  @ApiPropertyOptional({
    example: 60,
    minimum: r.shootoutSeconds[0],
    maximum: r.shootoutSeconds[1],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(r.shootoutSeconds[0])
  @Max(r.shootoutSeconds[1])
  shootoutSeconds?: number;
}
