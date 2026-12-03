import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
  Check,
} from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { User } from '../../auth/entities/user.entity';
import { Task } from '../../tasks/entities/task.entity';
import { Requirement } from './requirement.entity';

/**
 * Editable annotation attached to exactly one requirement or one task.
 * Distinct from task comments (decision T-05).
 */
@Entity('notes')
@Index('IDX_notes_requirement_created', ['requirementId', 'createdAt'])
@Index('IDX_notes_task_created', ['taskId', 'createdAt'])
@Check(
  'CHK_notes_single_parent',
  '("requirementId" IS NOT NULL AND "taskId" IS NULL) OR ("requirementId" IS NULL AND "taskId" IS NOT NULL)',
)
export class Note {
  @ApiProperty({ example: '6f1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d' })
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_notes_id' })
  id: string;

  @ApiPropertyOptional({ description: 'Requisito al que pertenece la nota' })
  @Column({ type: 'uuid', nullable: true })
  requirementId: string | null;

  @ManyToOne(() => Requirement, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'requirementId',
    foreignKeyConstraintName: 'FK_notes_requirement',
  })
  requirement?: Requirement | null;

  @ApiPropertyOptional({ description: 'Tarea a la que pertenece la nota' })
  @Column({ type: 'uuid', nullable: true })
  taskId: string | null;

  @ManyToOne(() => Task, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'taskId', foreignKeyConstraintName: 'FK_notes_task' })
  task?: Task | null;

  @ApiProperty({ description: 'Autor de la nota' })
  @Column({ type: 'uuid' })
  createdById: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'createdById',
    foreignKeyConstraintName: 'FK_notes_author',
  })
  author?: User;

  @ApiProperty({ example: 'Revisar con el cliente el formato del XML' })
  @Column({ type: 'text' })
  content: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn()
  deletedAt: Date | null;
}
