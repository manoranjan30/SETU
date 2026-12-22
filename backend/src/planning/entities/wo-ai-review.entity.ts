import { Entity, PrimaryColumn, Column, UpdateDateColumn } from 'typeorm';

@Entity('wo_ai_review')
export class WoAiReview {
  @PrimaryColumn({ type: 'int' })
  projectId: number;

  @PrimaryColumn({ type: 'int' })
  workOrderItemId: number;

  @Column({ type: 'varchar', length: 20 })
  status: 'PROPOSED' | 'DEFERRED';

  @Column({ type: 'int', nullable: true })
  activityId: number | null;

  @Column({ type: 'text' })
  reason: string;

  @Column({ type: 'varchar', length: 20 })
  origin: 'AI' | 'LEARNED' | 'MANUAL' | 'REFERENCE';

  @Column({ type: 'int' })
  updatedBy: number;

  @UpdateDateColumn()
  updatedAt: Date;
}
