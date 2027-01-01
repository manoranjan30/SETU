import { IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { FinishingScope, FinishingStatus, FinishingEntryMode } from './finishing.entity';
import { ArrayMaxSize, ArrayMinSize, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class SaveFinishingActivityDto {
  @IsString() @MaxLength(160) name: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsString() @MaxLength(100) category?: string;
  @IsIn(['FLOOR','UNIT','ROOM']) scope: FinishingScope;
  @IsOptional() @IsIn(['PERCENTAGE','STATUS']) entryMode?: FinishingEntryMode;
  @IsOptional() @IsArray() @IsString({ each: true }) @MaxLength(80, { each: true }) roomTypes?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) @MaxLength(120, { each: true }) roomNames?: string[] | null;
  @IsInt() @Min(1) @Max(10000) weight: number;
  @IsOptional() @IsInt() @Min(0) sequence?: number;
  @IsOptional() @IsInt() @Min(1) predecessorId?: number | null;
  @IsOptional() @IsInt() @Min(1) vendorId?: number | null;
  @IsOptional() @IsInt() @Min(1) engineerId?: number | null;
  @IsOptional() @IsInt() @Min(1) scheduleActivityId?: number | null;
  @IsOptional() @IsDateString({ strict: true }) plannedStart?: string | null;
  @IsOptional() @IsDateString({ strict: true }) plannedFinish?: string | null;
  @IsOptional() @IsBoolean() verificationRequired?: boolean;
  @IsOptional() @IsBoolean() active?: boolean;
}
export class SaveFinishingProgressDto {
  @IsInt() @Min(0) @Max(100) percent: number;
  @IsIn(['NOT_STARTED','IN_PROGRESS','ON_HOLD','COMPLETED','VERIFIED','NOT_APPLICABLE']) status: FinishingStatus;
  @IsOptional() @IsString() @MaxLength(4000) remarks?: string;
  @IsInt() @Min(0) revision: number;
}

export class SaveFinishingScheduleDto {
  @IsOptional() @IsDateString({ strict: true }) plannedFinish?: string | null;
  @IsOptional() @IsDateString({ strict: true }) achievedFinish?: string | null;
  @IsInt() @Min(0) revision: number;
}

export class ReorderFinishingDto {
  @IsArray() @IsInt({ each: true }) ids: number[];
}
class ProgressCell extends SaveFinishingProgressDto {
  @IsInt() @Min(1) activityId:number;
  @IsInt() @Min(1) targetId:number;
}
class ScheduleCell extends SaveFinishingScheduleDto {
  @IsInt() @Min(1) activityId:number;
  @IsInt() @Min(1) targetId:number;
}
export class ProgressBatch {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(()=>ProgressCell)
  entries:ProgressCell[];
}
export class ScheduleBatch {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(()=>ScheduleCell)
  entries:ScheduleCell[];
}
export class FinishingPlanningLinksDto {
  @IsObject() links: Record<string, number>;
}
