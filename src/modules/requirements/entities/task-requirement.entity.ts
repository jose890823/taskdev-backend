import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Task } from '../../tasks/entities/task.entity';
import { Requirement } from './requirement.entity';

/**
 * Free many-to-many link between a task and a requirement.
 * Linking never depends on task or requirement status (decision T-04).
 */
@Entity('task_requirements')
@Index('IDX_task_requirements_task', ['taskId'])
export class TaskRequirement {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_task_requirements',
  })
  requirementId: string;

  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_task_requirements',
  })
  taskId: string;

  @ManyToOne(() => Requirement, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'requirementId',
    foreignKeyConstraintName: 'FK_task_requirements_requirement',
  })
  requirement?: Requirement;

  @ManyToOne(() => Task, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'taskId',
    foreignKeyConstraintName: 'FK_task_requirements_task',
  })
  task?: Task;

  @Column({ type: 'uuid', nullable: true })
  createdById: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
