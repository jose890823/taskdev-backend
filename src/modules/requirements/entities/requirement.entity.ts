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
} from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TaskPriority } from '../../tasks/entities/task.entity';
import { Project } from '../../projects/entities/project.entity';
import { ProjectModule } from '../../project-modules/entities/project-module.entity';

export enum RequirementType {
  FUNCTIONAL = 'functional',
  NON_FUNCTIONAL = 'non_functional',
}

export enum RequirementStatus {
  DRAFT = 'draft',
  ACTIVE = 'active',
  DONE = 'done',
  DISCARDED = 'discarded',
}

@Entity('requirements')
@Index('IDX_requirements_project_position', ['projectId', 'position'])
@Index('IDX_requirements_module', ['moduleId'])
@Index('UQ_requirements_project_code', ['projectId', 'code'], {
  unique: true,
  where: '"deletedAt" IS NULL',
})
export class Requirement {
  @ApiProperty({ example: '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d' })
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_requirements_id',
  })
  id: string;

  @ApiProperty({ description: 'Proyecto al que pertenece' })
  @Column({ type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'projectId',
    foreignKeyConstraintName: 'FK_requirements_project',
  })
  project?: Project;

  @ApiPropertyOptional({ description: 'Modulo del proyecto (opcional)' })
  @Column({ type: 'uuid', nullable: true })
  moduleId: string | null;

  @ManyToOne(() => ProjectModule, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'moduleId',
    foreignKeyConstraintName: 'FK_requirements_module',
  })
  module?: ProjectModule | null;

  @ApiProperty({ example: 'RF-11', description: 'Codigo unico por proyecto' })
  @Column({ type: 'varchar', length: 30 })
  code: string;

  @ApiProperty({ enum: RequirementType, example: RequirementType.FUNCTIONAL })
  @Column({ type: 'enum', enum: RequirementType })
  type: RequirementType;

  @ApiProperty({ example: 'Emitir facturas electronicas' })
  @Column({ type: 'varchar', length: 500 })
  title: string;

  @ApiPropertyOptional()
  @Column({ type: 'text', nullable: true })
  description: string | null;

  @ApiPropertyOptional({ description: 'Criterios de aceptacion' })
  @Column({ type: 'text', nullable: true })
  acceptanceCriteria: string | null;

  @ApiProperty({ enum: TaskPriority, example: TaskPriority.MEDIUM })
  @Column({ type: 'enum', enum: TaskPriority, default: TaskPriority.MEDIUM })
  priority: TaskPriority;

  @ApiProperty({ enum: RequirementStatus, example: RequirementStatus.DRAFT })
  @Column({
    type: 'enum',
    enum: RequirementStatus,
    default: RequirementStatus.DRAFT,
  })
  status: RequirementStatus;

  @ApiProperty({ example: 0 })
  @Column({ type: 'int', default: 0 })
  position: number;

  @ApiProperty()
  @Column({ type: 'uuid' })
  createdById: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn()
  deletedAt: Date | null;
}
