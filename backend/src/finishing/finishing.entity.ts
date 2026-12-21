import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { EpsNode } from '../eps/eps.entity';
import { QualityUnit } from '../quality/entities/quality-unit.entity';
import { QualityRoom } from '../quality/entities/quality-room.entity';

export type FinishingScope = 'FLOOR' | 'UNIT' | 'ROOM';
export type FinishingEntryMode = 'PERCENTAGE' | 'STATUS';
export type FinishingStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'ON_HOLD' | 'COMPLETED' | 'VERIFIED' | 'NOT_APPLICABLE';

@Entity('finishing_activity')
@Index(['projectId'])
export class FinishingActivity {
  @PrimaryGeneratedColumn() id: number;
  @Column('int') projectId: number;
  @Column('varchar', { length: 160 }) name: string;
  @Column('text', { default: '' }) description: string;
  @Column('varchar', { length: 100, default: '' }) category: string;
  @Column('varchar', { length: 10 }) scope: FinishingScope;
  @Column('varchar', { length: 12, default: 'PERCENTAGE' }) entryMode: FinishingEntryMode;
  @Column('jsonb', { default: () => "'[]'::jsonb" }) roomTypes: string[];
  @Column('jsonb', { nullable: true }) roomNames: string[] | null;
  @Column('int', { default: 1 }) weight: number;
  @Column('int', { default: 0 }) sequence: number;
  @Column('int', { nullable: true }) predecessorId: number | null;
  @Column('int', { nullable: true }) vendorId: number | null;
  @Column('int', { nullable: true }) engineerId: number | null;
  @Column('int', { nullable: true }) scheduleActivityId: number | null;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) planningLinks: Record<string, number>;
  @Column('date', { nullable: true }) plannedStart: string | null;
  @Column('date', { nullable: true }) plannedFinish: string | null;
  @Column('boolean', { default: false }) verificationRequired: boolean;
  @Column('boolean', { default: true }) active: boolean;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('finishing_progress')
@Index(['projectId', 'activityId', 'targetId'], { unique: true })
export class FinishingProgress {
  @PrimaryGeneratedColumn() id: number;
  @Column('int') projectId: number;
  @Column('int') activityId: number;
  @Column('int') targetId: number;
  @Column('int', { nullable: true }) floorTargetId: number | null;
  @Column('int', { nullable: true }) unitTargetId: number | null;
  @Column('int', { nullable: true }) roomTargetId: number | null;
  @ManyToOne(() => EpsNode, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'floorTargetId' }) floorTarget: EpsNode | null;
  @ManyToOne(() => QualityUnit, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unitTargetId' }) unitTarget: QualityUnit | null;
  @ManyToOne(() => QualityRoom, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'roomTargetId' }) roomTarget: QualityRoom | null;
  @Column('int', { default: 0 }) percent: number;
  @Column('varchar', { length: 24 }) status: FinishingStatus;
  @Column('text', { default: '' }) remarks: string;
  @Column('int') updatedById: number;
  @Column('varchar', { length: 200 }) updatedByName: string;
  @Column('int', { default: 1 }) revision: number;
  @Column('date', { nullable: true }) completedOn: string | null;
  @Column('date', { nullable: true }) completedTargetDate: string | null;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('finishing_progress_history')
@Index(['projectId', 'activityId', 'targetId', 'createdAt'])
export class FinishingProgressHistory {
  @PrimaryGeneratedColumn() id: number;
  @Column('int') projectId: number;
  @Column('int') activityId: number;
  @Column('int') targetId: number;
  @Column('int') percent: number;
  @Column('varchar', { length: 24 }) status: FinishingStatus;
  @Column('text') remarks: string;
  @Column('int') actorId: number;
  @Column('varchar', { length: 200 }) actorName: string;
  @Column('int') revision: number;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('finishing_target_schedule')
@Index(['projectId', 'activityId', 'targetId'], { unique: true })
export class FinishingTargetSchedule {
  @PrimaryGeneratedColumn() id: number;
  @Column('int') projectId: number;
  @Column('int') activityId: number;
  @ManyToOne(() => FinishingActivity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'activityId' }) activity: FinishingActivity;
  @Column('int') targetId: number;
  @Column('int', { nullable: true }) floorTargetId: number | null;
  @Column('int', { nullable: true }) unitTargetId: number | null;
  @Column('int', { nullable: true }) roomTargetId: number | null;
  @ManyToOne(() => EpsNode, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'floorTargetId' }) floorTarget: EpsNode | null;
  @ManyToOne(() => QualityUnit, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'unitTargetId' }) unitTarget: QualityUnit | null;
  @ManyToOne(() => QualityRoom, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'roomTargetId' }) roomTarget: QualityRoom | null;
  @Column('date', { nullable: true }) plannedFinish: string | null;
  @Column('date', { nullable: true }) achievedFinish: string | null;
  @Column('int') updatedById: number;
  @Column('int', { default: 1 }) revision: number;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('finishing_schedule_history')
@Index(['projectId', 'activityId', 'targetId', 'id'])
export class FinishingScheduleHistory {
  @PrimaryGeneratedColumn() id: number;
  @Column('int') projectId: number;
  @Column('int') activityId: number;
  @ManyToOne(() => FinishingActivity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'activityId' }) activity: FinishingActivity;
  @Column('int') targetId: number;
  @Column('jsonb') before: Record<string, string | null>;
  @Column('jsonb') after: Record<string, string | null>;
  @Column('int') actorId: number;
  @Column('varchar', { length: 200 }) actorName: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}
