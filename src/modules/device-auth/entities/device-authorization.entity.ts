import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../auth/entities/user.entity';

export enum DeviceAuthorizationStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  DENIED = 'denied',
  /** Tokens were issued: the device code can never be used again. */
  CONSUMED = 'consumed',
}

/**
 * One OAuth 2.0 device authorization request (RFC 8628). The device keeps
 * the device code secret and polls with it; the user types the short user
 * code in the admin to approve or deny.
 */
@Entity('device_authorizations')
@Index('UQ_device_authorizations_device_code', ['deviceCodeHash'], {
  unique: true,
})
@Index('UQ_device_authorizations_pending_user_code', ['userCode'], {
  unique: true,
  where: `"status" = 'pending'`,
})
@Index('IDX_device_authorizations_ip_created', ['requestIp', 'createdAt'])
export class DeviceAuthorization {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_device_authorizations_id',
  })
  id: string;

  /** SHA-256 of the device code; the code itself is never stored. */
  @Column({ type: 'varchar', length: 64 })
  deviceCodeHash: string;

  /** Normalized user code, without the dash. */
  @Column({ type: 'varchar', length: 8 })
  userCode: string;

  /** What the device says it is, shown before approving (RF-H13). */
  @Column({ type: 'varchar', length: 100, nullable: true })
  clientName: string | null;

  @Column({ type: 'varchar', length: 45, nullable: true })
  requestIp: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  requestUserAgent: string | null;

  @Column({
    type: 'enum',
    enum: DeviceAuthorizationStatus,
    default: DeviceAuthorizationStatus.PENDING,
  })
  status: DeviceAuthorizationStatus;

  /** User who approved or denied. */
  @Column({ type: 'uuid', nullable: true })
  userId: string | null;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_device_authorizations_user',
  })
  user?: User | null;

  /** Minimum seconds between polls; grows by 5 on every slow_down. */
  @Column({ type: 'int', default: 5 })
  interval: number;

  @Column({ type: 'timestamp' })
  expiresAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  lastPolledAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  decidedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
