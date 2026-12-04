import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Single-row table (id = 1) with the active-key limits a super admin set from
 * the admin. When the row does not exist the code defaults apply.
 */
@Entity('api_key_limit_settings')
export class ApiKeyLimitSettings {
  @PrimaryColumn({ type: 'smallint' })
  id: number;

  @Column({ type: 'integer' })
  maxActivePerUser: number;

  @Column({ type: 'integer' })
  maxActivePerUserProject: number;

  @Column({ type: 'integer' })
  maxActivePerProject: number;

  @Column({ type: 'uuid', nullable: true })
  updatedById: string | null;

  @UpdateDateColumn()
  updatedAt: Date;
}
