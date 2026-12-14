import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { SnagItem } from './snag-item.entity';
import { SnagRound } from './snag-round.entity';

@Entity('snag_create_operation')
export class SnagCreateOperation {
  @PrimaryColumn({ name: 'round_id', type: 'int' })
  roundId: number;

  @ManyToOne(() => SnagRound, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'round_id' })
  round: SnagRound;

  @PrimaryColumn({ name: 'actor_id', type: 'int' })
  actorId: number;

  @PrimaryColumn({ name: 'operation_id', type: 'uuid' })
  operationId: string;

  @Column({ type: 'varchar', length: 64 })
  fingerprint: string;

  @Index('IDX_snag_create_operation_item')
  @Column({ name: 'item_id', type: 'int', nullable: true })
  itemId: number | null;

  @ManyToOne(() => SnagItem, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'item_id' })
  item: SnagItem | null;
}
