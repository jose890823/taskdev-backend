import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { Task, TaskPriority } from '../tasks/entities/task.entity';
import { Project } from '../projects/entities/project.entity';
import { ProjectModule } from '../project-modules/entities/project-module.entity';
import { ProjectsService } from '../projects/projects.service';
import { ActivityService } from '../activity/activity.service';
import { ActivityType } from '../activity/entities/activity-log.entity';
import {
  canCreateTask,
  canDeleteTask,
} from '../../common/utils/task-permissions.util';
import {
  Requirement,
  RequirementStatus,
  RequirementType,
} from './entities/requirement.entity';
import { TaskRequirement } from './entities/task-requirement.entity';
import { Note } from './entities/note.entity';
import {
  CreateRequirementDto,
  ImportRequirementsDto,
  MAX_IMPORTED_REQUIREMENTS,
  REQUIREMENT_NO_MODULE,
  RequirementQueryDto,
  UpdateRequirementDto,
} from './dto';
import {
  isValidRequirementCode,
  nextRequirementCode,
  normalizeRequirementCode,
} from './utils/requirement-code.util';
import { parseRequirementsMarkdown } from './utils/requirements-markdown.util';

const PG_UNIQUE_VIOLATION = '23505';
const AUTO_CODE_ATTEMPTS = 3;

export interface RequirementProgress {
  totalTasks: number;
  completedTasks: number;
  /** null when no task is linked ("sin tareas", never 0 %). */
  percent: number | null;
  hasTasks: boolean;
  isFullyCompleted: boolean;
}

export interface RequirementView {
  id: string;
  projectId: string;
  moduleId: string | null;
  code: string;
  type: RequirementType;
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  priority: TaskPriority;
  status: RequirementStatus;
  position: number;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  progress: RequirementProgress;
}

export interface LinkedTaskView {
  id: string;
  systemCode: string | null;
  title: string;
  type: string;
  priority: string;
  parentId: string | null;
  completedAt: Date | null;
  linkedAt: Date;
  status: {
    id: string;
    name: string;
    color: string | null;
    isCompleted: boolean;
  } | null;
}

export interface RequirementDetailView extends RequirementView {
  tasks: LinkedTaskView[];
  notesCount: number;
}

export interface ProjectRequirementsSummary {
  projectId: string;
  /** Requirements that are not discarded. */
  total: number;
  /** Requirements marked done by hand. */
  done: number;
  /** done / total, rounded down; null when total is 0. */
  percentDone: number | null;
  discarded: number;
  byStatus: Record<RequirementStatus, number>;
  byType: Record<RequirementType, { total: number; done: number }>;
  /** Non-discarded requirements without linked tasks. */
  withoutTasks: number;
  /** Non-discarded requirements whose linked tasks are all completed. */
  fullyProgressed: number;
}

interface ProgressRow {
  requirementId: string;
  total: number | string;
  completed: number | string;
}

interface LinkedTaskRow {
  id: string;
  systemCode: string | null;
  title: string;
  type: string;
  priority: string;
  parentId: string | null;
  completedAt: Date | null;
  linkedAt: Date;
  statusId: string | null;
  statusName: string | null;
  statusColor: string | null;
  statusIsCompleted: boolean | null;
}

export const EMPTY_PROGRESS: RequirementProgress = {
  totalTasks: 0,
  completedTasks: 0,
  percent: null,
  hasTasks: false,
  isFullyCompleted: false,
};

/** Progress from linked-task counts (RF-R05, RF-R10). */
export function buildProgress(
  total: number,
  completed: number,
): RequirementProgress {
  if (total <= 0) return { ...EMPTY_PROGRESS };
  const safeCompleted = Math.min(Math.max(completed, 0), total);
  return {
    totalTasks: total,
    completedTasks: safeCompleted,
    // floor: 100 only when every linked task is completed
    percent: Math.floor((safeCompleted * 100) / total),
    hasTasks: true,
    isFullyCompleted: safeCompleted === total,
  };
}

function isUniqueViolation(error: unknown): boolean {
  const err = error as { code?: string; driverError?: { code?: string } };
  return (
    err?.code === PG_UNIQUE_VIOLATION ||
    err?.driverError?.code === PG_UNIQUE_VIOLATION
  );
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

@Injectable()
export class RequirementsService {
  private readonly logger = new Logger(RequirementsService.name);

  constructor(
    @InjectRepository(Requirement)
    private readonly requirementRepository: Repository<Requirement>,
    @InjectRepository(TaskRequirement)
    private readonly linkRepository: Repository<TaskRequirement>,
    @InjectRepository(Note)
    private readonly noteRepository: Repository<Note>,
    @InjectRepository(Task)
    private readonly taskRepository: Repository<Task>,
    @InjectRepository(Project)
    private readonly projectRepository: Repository<Project>,
    @InjectRepository(ProjectModule)
    private readonly moduleRepository: Repository<ProjectModule>,
    private readonly projectsService: ProjectsService,
    private readonly activityService: ActivityService,
    private readonly dataSource: DataSource,
  ) {}

  // ============================================
  // ACCESS
  // ============================================

  /** Any project member (viewer included) can read requirements. */
  async assertCanRead(projectId: string, user: User): Promise<void> {
    await this.projectsService.verifyMemberAccess(
      projectId,
      user.id,
      user.isSuperAdmin(),
    );
  }

  /** owner/admin/member manage requirements and their links. */
  async assertCanWrite(projectId: string, user: User): Promise<void> {
    if (user.isSuperAdmin()) return;
    const role = await this.projectsService.getMemberRole(projectId, user.id);
    if (role === null) {
      throw new ForbiddenException('No tienes acceso a este proyecto');
    }
    if (!canCreateTask(role)) {
      throw new ForbiddenException(
        'No tienes permisos para gestionar requisitos en este proyecto',
      );
    }
  }

  /** Only owner/admin delete requirements (same rule as deleting tasks). */
  async assertCanDelete(projectId: string, user: User): Promise<void> {
    if (user.isSuperAdmin()) return;
    const role = await this.projectsService.getMemberRole(projectId, user.id);
    if (role === null) {
      throw new ForbiddenException('No tienes acceso a este proyecto');
    }
    if (!canDeleteTask(role)) {
      throw new ForbiddenException(
        'No tienes permisos para eliminar requisitos en este proyecto',
      );
    }
  }

  async ensureProjectExists(projectId: string): Promise<void> {
    const exists = await this.projectRepository.exists({
      where: { id: projectId },
    });
    if (!exists) throw new NotFoundException('Proyecto no encontrado');
  }

  async findById(id: string): Promise<Requirement> {
    const requirement = await this.requirementRepository.findOne({
      where: { id },
    });
    if (!requirement) throw new NotFoundException('Requisito no encontrado');
    return requirement;
  }

  // ============================================
  // CRUD
  // ============================================

  async create(
    projectId: string,
    dto: CreateRequirementDto,
    user: User,
  ): Promise<RequirementView> {
    await this.assertCanWrite(projectId, user);
    await this.ensureProjectExists(projectId);
    const moduleId = await this.resolveModuleId(projectId, dto.moduleId);
    const position = dto.position ?? (await this.nextPosition(projectId));

    const base = {
      projectId,
      moduleId,
      type: dto.type,
      title: dto.title.trim(),
      description: dto.description ?? null,
      acceptanceCriteria: dto.acceptanceCriteria ?? null,
      priority: dto.priority ?? TaskPriority.MEDIUM,
      status: dto.status ?? RequirementStatus.DRAFT,
      position,
      createdById: user.id,
    };

    let saved: Requirement;
    if (dto.code !== undefined) {
      const code = this.parseCode(dto.code);
      await this.assertCodeAvailable(projectId, code);
      saved = await this.saveUnique(
        this.requirementRepository.create({ ...base, code }),
        code,
      );
    } else {
      saved = await this.saveWithGeneratedCode(projectId, base);
    }

    this.logger.log(
      `Requisito ${saved.code} creado en proyecto ${projectId} por ${user.id}`,
    );
    await this.activityService.log({
      userId: user.id,
      type: ActivityType.REQUIREMENT_CREATED,
      description: `Requisito ${saved.code} creado: ${saved.title}`,
      projectId,
      metadata: { requirementId: saved.id, code: saved.code },
    });

    return this.toView(saved, { ...EMPTY_PROGRESS });
  }

  async findByProject(
    projectId: string,
    query: RequirementQueryDto,
  ): Promise<RequirementView[]> {
    const qb = this.requirementRepository
      .createQueryBuilder('r')
      .where('r.projectId = :projectId', { projectId });

    if (query.type) qb.andWhere('r.type = :type', { type: query.type });
    if (query.status) {
      qb.andWhere('r.status = :status', { status: query.status });
    }
    if (query.moduleId === REQUIREMENT_NO_MODULE) {
      qb.andWhere('r.moduleId IS NULL');
    } else if (query.moduleId) {
      qb.andWhere('r.moduleId = :moduleId', { moduleId: query.moduleId });
    }
    const search = query.search?.trim();
    if (search) {
      qb.andWhere(
        "(r.code ILIKE :search ESCAPE '\\' OR r.title ILIKE :search ESCAPE '\\')",
        { search: `%${escapeLike(search)}%` },
      );
    }

    const requirements = await qb
      .orderBy('r.type', 'ASC')
      .addOrderBy('r.position', 'ASC')
      .addOrderBy('r.code', 'ASC')
      .getMany();

    const progressById = await this.getProgressForProject(projectId);
    const views = requirements.map((r) =>
      this.toView(r, progressById.get(r.id) ?? { ...EMPTY_PROGRESS }),
    );

    return views.filter((view) => this.matchesProgressFilters(view, query));
  }

  async findDetail(requirement: Requirement): Promise<RequirementDetailView> {
    const [tasks, notesCount] = await Promise.all([
      this.getLinkedTasks(requirement.id),
      this.noteRepository.count({ where: { requirementId: requirement.id } }),
    ]);
    const completed = tasks.filter((t) => t.status?.isCompleted).length;
    return {
      ...this.toView(requirement, buildProgress(tasks.length, completed)),
      tasks,
      notesCount,
    };
  }

  async update(
    requirement: Requirement,
    dto: UpdateRequirementDto,
    user: User,
  ): Promise<RequirementView> {
    await this.assertCanWrite(requirement.projectId, user);
    const wasDone = requirement.status === RequirementStatus.DONE;

    if (dto.code !== undefined) {
      const code = this.parseCode(dto.code);
      if (code !== requirement.code) {
        await this.assertCodeAvailable(requirement.projectId, code);
        requirement.code = code;
      }
    }
    if (dto.moduleId !== undefined) {
      requirement.moduleId = await this.resolveModuleId(
        requirement.projectId,
        dto.moduleId,
      );
    }
    if (dto.type !== undefined) requirement.type = dto.type;
    if (dto.title !== undefined) requirement.title = dto.title.trim();
    if (dto.description !== undefined) {
      requirement.description = dto.description;
    }
    if (dto.acceptanceCriteria !== undefined) {
      requirement.acceptanceCriteria = dto.acceptanceCriteria;
    }
    if (dto.priority !== undefined) requirement.priority = dto.priority;
    if (dto.status !== undefined) requirement.status = dto.status;
    if (dto.position !== undefined) requirement.position = dto.position;

    const saved = await this.saveUnique(requirement, requirement.code);

    if (!wasDone && saved.status === RequirementStatus.DONE) {
      await this.activityService.log({
        userId: user.id,
        type: ActivityType.REQUIREMENT_COMPLETED,
        description: `Requisito ${saved.code} marcado como completo`,
        projectId: saved.projectId,
        metadata: { requirementId: saved.id, code: saved.code },
      });
    }

    const progress = await this.getProgressForRequirements([saved.id]);
    return this.toView(saved, progress.get(saved.id) ?? { ...EMPTY_PROGRESS });
  }

  /** Soft delete; its task links are removed so none are left behind. */
  async remove(requirement: Requirement, user: User): Promise<void> {
    await this.assertCanDelete(requirement.projectId, user);
    await this.dataSource.transaction(async (manager) => {
      await manager.delete(TaskRequirement, { requirementId: requirement.id });
      await manager.softDelete(Requirement, { id: requirement.id });
    });
    this.logger.log(
      `Requisito ${requirement.code} eliminado por ${user.id} (proyecto ${requirement.projectId})`,
    );
  }

  async reorder(projectId: string, ids: string[], user: User): Promise<void> {
    await this.assertCanWrite(projectId, user);
    const found = await this.requirementRepository.find({
      where: { id: In(ids), projectId },
      select: ['id'],
    });
    if (found.length !== ids.length) {
      throw new BadRequestException(
        'Uno o mas requisitos no existen o no pertenecen al proyecto',
      );
    }
    await this.dataSource.transaction(async (manager) => {
      for (const [position, id] of ids.entries()) {
        await manager.update(Requirement, { id }, { position });
      }
    });
  }

  async getProjectSummary(
    projectId: string,
  ): Promise<ProjectRequirementsSummary> {
    const [requirements, progressById] = await Promise.all([
      this.requirementRepository.find({
        where: { projectId },
        select: ['id', 'type', 'status'],
      }),
      this.getProgressForProject(projectId),
    ]);

    const summary: ProjectRequirementsSummary = {
      projectId,
      total: 0,
      done: 0,
      percentDone: null,
      discarded: 0,
      byStatus: {
        [RequirementStatus.DRAFT]: 0,
        [RequirementStatus.ACTIVE]: 0,
        [RequirementStatus.DONE]: 0,
        [RequirementStatus.DISCARDED]: 0,
      },
      byType: {
        [RequirementType.FUNCTIONAL]: { total: 0, done: 0 },
        [RequirementType.NON_FUNCTIONAL]: { total: 0, done: 0 },
      },
      withoutTasks: 0,
      fullyProgressed: 0,
    };

    for (const requirement of requirements) {
      summary.byStatus[requirement.status] += 1;
      if (requirement.status === RequirementStatus.DISCARDED) {
        summary.discarded += 1;
        continue;
      }
      const isDone = requirement.status === RequirementStatus.DONE;
      summary.total += 1;
      summary.byType[requirement.type].total += 1;
      if (isDone) {
        summary.done += 1;
        summary.byType[requirement.type].done += 1;
      }
      const progress = progressById.get(requirement.id);
      if (!progress?.hasTasks) summary.withoutTasks += 1;
      if (progress?.isFullyCompleted) summary.fullyProgressed += 1;
    }

    summary.percentDone =
      summary.total > 0
        ? Math.floor((summary.done * 100) / summary.total)
        : null;
    return summary;
  }

  // ============================================
  // IMPORT
  // ============================================

  async importMarkdown(
    projectId: string,
    dto: ImportRequirementsDto,
    user: User,
  ): Promise<{
    totalFound: number;
    created: {
      id: string;
      code: string;
      type: RequirementType;
      title: string;
    }[];
    skipped: {
      code: string;
      line: number;
      reason: 'already_exists' | 'duplicate_in_document' | 'missing_title';
    }[];
  }> {
    await this.assertCanWrite(projectId, user);
    await this.ensureProjectExists(projectId);

    const parsed = parseRequirementsMarkdown(dto.markdown);
    if (parsed.requirements.length === 0) {
      throw new BadRequestException(
        'No se encontraron requisitos con codigo RF-xx o RNF-xx seguido de un titulo',
      );
    }
    if (parsed.requirements.length > MAX_IMPORTED_REQUIREMENTS) {
      throw new BadRequestException(
        `No se pueden importar mas de ${MAX_IMPORTED_REQUIREMENTS} requisitos a la vez`,
      );
    }
    const moduleId = await this.resolveModuleId(projectId, dto.moduleId);

    const existing = await this.requirementRepository.find({
      where: { projectId },
      select: ['code'],
    });
    const existingCodes = new Set(existing.map((r) => r.code));

    const skipped: {
      code: string;
      line: number;
      reason: 'already_exists' | 'duplicate_in_document' | 'missing_title';
    }[] = [
      ...parsed.duplicates.map((d) => ({
        ...d,
        reason: 'duplicate_in_document' as const,
      })),
      ...parsed.withoutTitle.map((d) => ({
        ...d,
        reason: 'missing_title' as const,
      })),
    ];
    const toCreate = parsed.requirements.filter((item) => {
      if (!existingCodes.has(item.code)) return true;
      skipped.push({
        code: item.code,
        line: item.line,
        reason: 'already_exists',
      });
      return false;
    });
    skipped.sort((a, b) => a.line - b.line);

    let startPosition = await this.nextPosition(projectId);
    const entities = toCreate.map((item) =>
      this.requirementRepository.create({
        projectId,
        moduleId,
        code: item.code,
        type: item.type,
        title: item.title,
        description: null,
        acceptanceCriteria: null,
        priority: TaskPriority.MEDIUM,
        status: dto.status ?? RequirementStatus.DRAFT,
        position: startPosition++,
        createdById: user.id,
      }),
    );

    let saved: Requirement[] = [];
    if (entities.length > 0) {
      try {
        saved = await this.dataSource.transaction((manager) =>
          manager.save(Requirement, entities, { chunk: 200 }),
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException(
            'Otro usuario creo requisitos con los mismos codigos al mismo tiempo. Vuelve a importar',
          );
        }
        throw error;
      }
      await this.activityService.log({
        userId: user.id,
        type: ActivityType.REQUIREMENT_CREATED,
        description: `${saved.length} requisitos importados desde Markdown`,
        projectId,
        metadata: { imported: saved.map((r) => r.code) },
      });
    }

    return {
      totalFound:
        parsed.requirements.length +
        parsed.duplicates.length +
        parsed.withoutTitle.length,
      created: saved.map((r) => ({
        id: r.id,
        code: r.code,
        type: r.type,
        title: r.title,
      })),
      skipped,
    };
  }

  // ============================================
  // LINKS (free: no status checks, decision T-04)
  // ============================================

  async linkTasks(
    requirement: Requirement,
    taskIds: string[],
    user: User,
  ): Promise<{
    requirementId: string;
    linkedTaskIds: string[];
    alreadyLinkedTaskIds: string[];
    progress: RequirementProgress;
  }> {
    await this.assertCanWrite(requirement.projectId, user);
    const tasks = await this.taskRepository.find({
      where: { id: In(taskIds) },
      select: ['id', 'projectId'],
    });
    const foundIds = new Set(tasks.map((t) => t.id));
    const missing = taskIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new NotFoundException(
        `Tareas no encontradas: ${missing.join(', ')}`,
      );
    }
    if (tasks.some((t) => t.projectId !== requirement.projectId)) {
      throw new BadRequestException(
        'Solo se pueden vincular tareas del mismo proyecto que el requisito',
      );
    }

    const { inserted, existing } = await this.insertLinks(
      taskIds.map((taskId) => ({ requirementId: requirement.id, taskId })),
      user.id,
    );
    const linkedTaskIds = inserted.map((pair) => pair.taskId);

    if (linkedTaskIds.length > 0) {
      await this.activityService.log({
        userId: user.id,
        type: ActivityType.REQUIREMENT_TASK_LINKED,
        description: `${linkedTaskIds.length} tarea(s) vinculada(s) al requisito ${requirement.code}`,
        projectId: requirement.projectId,
        taskId: linkedTaskIds.length === 1 ? linkedTaskIds[0] : undefined,
        metadata: { requirementId: requirement.id, taskIds: linkedTaskIds },
      });
    }

    const progress = await this.getProgressForRequirements([requirement.id]);
    return {
      requirementId: requirement.id,
      linkedTaskIds,
      alreadyLinkedTaskIds: existing.map((pair) => pair.taskId),
      progress: progress.get(requirement.id) ?? { ...EMPTY_PROGRESS },
    };
  }

  /** Idempotent: unlinking a task that is not linked is not an error. */
  async unlinkTask(
    requirement: Requirement,
    taskId: string,
    user: User,
  ): Promise<{
    requirementId: string;
    taskId: string;
    unlinked: boolean;
    progress: RequirementProgress;
  }> {
    await this.assertCanWrite(requirement.projectId, user);
    const result = await this.linkRepository.delete({
      requirementId: requirement.id,
      taskId,
    });
    const unlinked = (result.affected ?? 0) > 0;
    if (unlinked) {
      await this.activityService.log({
        userId: user.id,
        type: ActivityType.REQUIREMENT_TASK_UNLINKED,
        description: `Tarea desvinculada del requisito ${requirement.code}`,
        projectId: requirement.projectId,
        taskId,
        metadata: { requirementId: requirement.id },
      });
    }
    const progress = await this.getProgressForRequirements([requirement.id]);
    return {
      requirementId: requirement.id,
      taskId,
      unlinked,
      progress: progress.get(requirement.id) ?? { ...EMPTY_PROGRESS },
    };
  }

  async getTaskRequirements(taskId: string): Promise<RequirementView[]> {
    const requirements = await this.requirementRepository
      .createQueryBuilder('r')
      .innerJoin(TaskRequirement, 'tr', 'tr.requirementId = r.id')
      .where('tr.taskId = :taskId', { taskId })
      .orderBy('r.type', 'ASC')
      .addOrderBy('r.position', 'ASC')
      .addOrderBy('r.code', 'ASC')
      .getMany();
    const progressById = await this.getProgressForRequirements(
      requirements.map((r) => r.id),
    );
    return requirements.map((r) =>
      this.toView(r, progressById.get(r.id) ?? { ...EMPTY_PROGRESS }),
    );
  }

  async linkRequirementsToTask(
    task: Task,
    requirementIds: string[],
    user: User,
  ): Promise<{
    taskId: string;
    linkedRequirementIds: string[];
    alreadyLinkedRequirementIds: string[];
  }> {
    const projectId = this.requireProjectTask(task);
    await this.assertCanWrite(projectId, user);
    const requirements = await this.requirementRepository.find({
      where: { id: In(requirementIds) },
      select: ['id', 'projectId', 'code'],
    });
    const foundIds = new Set(requirements.map((r) => r.id));
    const missing = requirementIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new NotFoundException(
        `Requisitos no encontrados: ${missing.join(', ')}`,
      );
    }
    if (requirements.some((r) => r.projectId !== projectId)) {
      throw new BadRequestException(
        'Solo se pueden vincular requisitos del mismo proyecto que la tarea',
      );
    }

    const { inserted, existing } = await this.insertLinks(
      requirementIds.map((requirementId) => ({
        requirementId,
        taskId: task.id,
      })),
      user.id,
    );
    const linkedRequirementIds = inserted.map((pair) => pair.requirementId);
    const codeById = new Map(requirements.map((r) => [r.id, r.code]));

    for (const requirementId of linkedRequirementIds) {
      await this.activityService.log({
        userId: user.id,
        type: ActivityType.REQUIREMENT_TASK_LINKED,
        description: `Tarea vinculada al requisito ${codeById.get(requirementId)}`,
        projectId,
        taskId: task.id,
        metadata: { requirementId, taskIds: [task.id] },
      });
    }

    return {
      taskId: task.id,
      linkedRequirementIds,
      alreadyLinkedRequirementIds: existing.map((pair) => pair.requirementId),
    };
  }

  /** Idempotent: the requirement may even be already deleted. */
  async unlinkRequirementFromTask(
    task: Task,
    requirementId: string,
    user: User,
  ): Promise<{ taskId: string; requirementId: string; unlinked: boolean }> {
    const projectId = this.requireProjectTask(task);
    await this.assertCanWrite(projectId, user);
    const result = await this.linkRepository.delete({
      requirementId,
      taskId: task.id,
    });
    const unlinked = (result.affected ?? 0) > 0;
    if (unlinked) {
      await this.activityService.log({
        userId: user.id,
        type: ActivityType.REQUIREMENT_TASK_UNLINKED,
        description: 'Tarea desvinculada de un requisito',
        projectId,
        taskId: task.id,
        metadata: { requirementId },
      });
    }
    return { taskId: task.id, requirementId, unlinked };
  }

  // ============================================
  // PROGRESS (one aggregated query, RNF-R03)
  // ============================================

  async getProgressForProject(
    projectId: string,
  ): Promise<Map<string, RequirementProgress>> {
    const rows: ProgressRow[] = await this.dataSource.query(
      `SELECT tr."requirementId" AS "requirementId",
              COUNT(t."id")::int AS "total",
              (COUNT(t."id") FILTER (WHERE s."isCompleted" = true))::int AS "completed"
         FROM "task_requirements" tr
         INNER JOIN "requirements" r ON r."id" = tr."requirementId" AND r."deletedAt" IS NULL
         INNER JOIN "tasks" t ON t."id" = tr."taskId" AND t."deletedAt" IS NULL
         LEFT JOIN "task_statuses" s ON s."id" = t."statusId"
        WHERE r."projectId" = $1
        GROUP BY tr."requirementId"`,
      [projectId],
    );
    return this.toProgressMap(rows);
  }

  async getProgressForRequirements(
    requirementIds: string[],
  ): Promise<Map<string, RequirementProgress>> {
    if (requirementIds.length === 0) return new Map();
    const rows: ProgressRow[] = await this.dataSource.query(
      `SELECT tr."requirementId" AS "requirementId",
              COUNT(t."id")::int AS "total",
              (COUNT(t."id") FILTER (WHERE s."isCompleted" = true))::int AS "completed"
         FROM "task_requirements" tr
         INNER JOIN "tasks" t ON t."id" = tr."taskId" AND t."deletedAt" IS NULL
         LEFT JOIN "task_statuses" s ON s."id" = t."statusId"
        WHERE tr."requirementId" = ANY($1::uuid[])
        GROUP BY tr."requirementId"`,
      [requirementIds],
    );
    return this.toProgressMap(rows);
  }

  // ============================================
  // HELPERS
  // ============================================

  private toProgressMap(rows: ProgressRow[]): Map<string, RequirementProgress> {
    return new Map(
      rows.map((row) => [
        row.requirementId,
        buildProgress(Number(row.total), Number(row.completed)),
      ]),
    );
  }

  private async getLinkedTasks(
    requirementId: string,
  ): Promise<LinkedTaskView[]> {
    const rows: LinkedTaskRow[] = await this.dataSource.query(
      `SELECT t."id", t."systemCode", t."title", t."type", t."priority",
              t."parentId", t."completedAt", tr."createdAt" AS "linkedAt",
              s."id" AS "statusId", s."name" AS "statusName",
              s."color" AS "statusColor", s."isCompleted" AS "statusIsCompleted"
         FROM "task_requirements" tr
         INNER JOIN "tasks" t ON t."id" = tr."taskId" AND t."deletedAt" IS NULL
         LEFT JOIN "task_statuses" s ON s."id" = t."statusId"
        WHERE tr."requirementId" = $1
        ORDER BY t."position" ASC, t."createdAt" ASC`,
      [requirementId],
    );
    return rows.map((row) => ({
      id: row.id,
      systemCode: row.systemCode,
      title: row.title,
      type: row.type,
      priority: row.priority,
      parentId: row.parentId,
      completedAt: row.completedAt,
      linkedAt: row.linkedAt,
      status: row.statusId
        ? {
            id: row.statusId,
            name: row.statusName ?? '',
            color: row.statusColor,
            isCompleted: row.statusIsCompleted === true,
          }
        : null,
    }));
  }

  private async insertLinks(
    pairs: { requirementId: string; taskId: string }[],
    userId: string,
  ): Promise<{
    inserted: { requirementId: string; taskId: string }[];
    existing: { requirementId: string; taskId: string }[];
  }> {
    return this.dataSource.transaction(async (manager: EntityManager) => {
      const current = await manager.find(TaskRequirement, {
        where: pairs.map((pair) => ({ ...pair })),
        select: ['requirementId', 'taskId'],
      });
      const key = (pair: { requirementId: string; taskId: string }) =>
        `${pair.requirementId}:${pair.taskId}`;
      const currentKeys = new Set(current.map(key));
      const toInsert = pairs.filter((pair) => !currentKeys.has(key(pair)));
      if (toInsert.length > 0) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(TaskRequirement)
          .values(toInsert.map((pair) => ({ ...pair, createdById: userId })))
          .orIgnore()
          .execute();
      }
      return {
        inserted: toInsert,
        existing: pairs.filter((pair) => currentKeys.has(key(pair))),
      };
    });
  }

  private requireProjectTask(task: Task): string {
    if (!task.projectId) {
      throw new BadRequestException(
        'Solo las tareas de un proyecto pueden vincularse a requisitos',
      );
    }
    return task.projectId;
  }

  private parseCode(raw: string): string {
    const code = normalizeRequirementCode(raw);
    if (!isValidRequirementCode(code)) {
      throw new BadRequestException(
        'El codigo debe tener el formato PREFIJO-NUMERO, por ejemplo RF-01 o RNF-02',
      );
    }
    return code;
  }

  private async assertCodeAvailable(
    projectId: string,
    code: string,
  ): Promise<void> {
    const taken = await this.requirementRepository.exists({
      where: { projectId, code },
    });
    if (taken) {
      throw new ConflictException(
        `Ya existe un requisito con el codigo ${code} en este proyecto`,
      );
    }
  }

  private async saveUnique(
    requirement: Requirement,
    code: string,
  ): Promise<Requirement> {
    try {
      return await this.requirementRepository.save(requirement);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          `Ya existe un requisito con el codigo ${code} en este proyecto`,
        );
      }
      throw error;
    }
  }

  private async saveWithGeneratedCode(
    projectId: string,
    base: Omit<
      Requirement,
      'id' | 'code' | 'createdAt' | 'updatedAt' | 'deletedAt'
    >,
  ): Promise<Requirement> {
    for (let attempt = 1; attempt <= AUTO_CODE_ATTEMPTS; attempt++) {
      const used = await this.requirementRepository.find({
        where: { projectId },
        select: ['code'],
        withDeleted: true,
      });
      const code = nextRequirementCode(
        base.type,
        used.map((r) => r.code),
      );
      try {
        return await this.requirementRepository.save(
          this.requirementRepository.create({ ...base, code }),
        );
      } catch (error) {
        if (!isUniqueViolation(error) || attempt === AUTO_CODE_ATTEMPTS) {
          if (isUniqueViolation(error)) {
            throw new ConflictException(
              'No se pudo generar un codigo unico, intentalo de nuevo',
            );
          }
          throw error;
        }
      }
    }
    // Unreachable: the loop either returns or throws.
    throw new ConflictException('No se pudo generar un codigo unico');
  }

  private async resolveModuleId(
    projectId: string,
    moduleId: string | null | undefined,
  ): Promise<string | null> {
    if (!moduleId) return null;
    const exists = await this.moduleRepository.exists({
      where: { id: moduleId, projectId },
    });
    if (!exists) {
      throw new BadRequestException('El modulo no existe en este proyecto');
    }
    return moduleId;
  }

  private async nextPosition(projectId: string): Promise<number> {
    const row = await this.requirementRepository
      .createQueryBuilder('r')
      .select('MAX(r.position)', 'max')
      .where('r.projectId = :projectId', { projectId })
      .getRawOne<{ max: number | null }>();
    return row?.max === null || row?.max === undefined
      ? 0
      : Number(row.max) + 1;
  }

  private matchesProgressFilters(
    view: RequirementView,
    query: RequirementQueryDto,
  ): boolean {
    const { progress } = view;
    if (query.hasTasks !== undefined && progress.hasTasks !== query.hasTasks) {
      return false;
    }
    const hasRange =
      query.minProgress !== undefined || query.maxProgress !== undefined;
    if (!hasRange) return true;
    if (progress.percent === null) return false;
    if (query.minProgress !== undefined && progress.percent < query.minProgress)
      return false;
    if (query.maxProgress !== undefined && progress.percent > query.maxProgress)
      return false;
    return true;
  }

  toView(
    requirement: Requirement,
    progress: RequirementProgress,
  ): RequirementView {
    return {
      id: requirement.id,
      projectId: requirement.projectId,
      moduleId: requirement.moduleId,
      code: requirement.code,
      type: requirement.type,
      title: requirement.title,
      description: requirement.description,
      acceptanceCriteria: requirement.acceptanceCriteria,
      priority: requirement.priority,
      status: requirement.status,
      position: requirement.position,
      createdById: requirement.createdById,
      createdAt: requirement.createdAt,
      updatedAt: requirement.updatedAt,
      progress,
    };
  }
}
