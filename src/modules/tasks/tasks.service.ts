import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Task, TaskType } from './entities/task.entity';
import { TaskAssignee } from './entities/task-assignee.entity';
import { CreateTaskDto, UpdateTaskDto, BulkPositionItemDto } from './dto';
import { TaskStatusesService } from '../task-statuses/task-statuses.service';
import { ProjectsService } from '../projects/projects.service';
import { OrganizationsService } from '../organizations/organizations.service';
import { User } from '../auth/entities/user.entity';
import { isUuid } from '../../common/utils/identifier.util';
import {
  canCreateTask,
  canEditTask,
  canDeleteTask,
} from '../../common/utils/task-permissions.util';
import { Comment } from '../comments/entities/comment.entity';
import { TaskCommentRead } from '../comments/entities/task-comment-read.entity';
import { TaskAiUsageService } from './task-ai-usage.service';
import { OrganizationRole } from '../organizations/entities/organization-member.entity';

/** A person shown beside a task: who created it, or who assigned someone. */
export interface PersonRef {
  id: string;
  firstName: string;
  lastName: string;
}

export interface TaskAssigneeRef {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  /** Who assigned this person; null on assignments older than the record. */
  assignedBy: PersonRef | null;
}

export interface TaskWithAssignees {
  id: string;
  assignees: TaskAssigneeRef[];
  [key: string]: unknown;
}

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    @InjectRepository(Task)
    private readonly taskRepository: Repository<Task>,
    @InjectRepository(TaskAssignee)
    private readonly taskAssigneeRepository: Repository<TaskAssignee>,
    private readonly taskAiUsageService: TaskAiUsageService,
    private readonly taskStatusesService: TaskStatusesService,
    private readonly projectsService: ProjectsService,
    private readonly organizationsService: OrganizationsService,
    private readonly dataSource: DataSource,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(dto: CreateTaskDto, user: User): Promise<Task> {
    let statusId = dto.statusId;

    if (!statusId) {
      const defaultStatus = await this.taskStatusesService.getDefaultStatus(
        dto.projectId || null,
      );
      statusId = defaultStatus?.id ?? undefined;
    }

    // Extract assignedToIds before saving
    const assignedToIds =
      dto.assignedToIds || (dto.assignedToId ? [dto.assignedToId] : []);

    const task = this.taskRepository.create({
      ...dto,
      type: dto.type || (dto.projectId ? TaskType.PROJECT : TaskType.DAILY),
      statusId,
      createdById: user.id,
      assignedToId: assignedToIds[0] || null,
    });
    await this.taskRepository.save(task);

    // Save assignees in join table
    if (assignedToIds.length > 0) {
      await this.saveAssignees(task.id, assignedToIds, user.id);

      // Emitir evento task.assigned para cada asignado (excepto el creador)
      const assignerName = `${user.firstName} ${user.lastName}`;
      for (const assigneeId of assignedToIds) {
        if (assigneeId !== user.id) {
          this.eventEmitter.emit('task.assigned', {
            taskId: task.id,
            projectId: task.projectId || undefined,
            taskTitle: task.title,
            taskPriority: task.priority,
            assignedToId: assigneeId,
            assignedByName: assignerName,
          });
        }
      }
    }

    this.logger.log(`Tarea creada: ${task.title} por ${user.email}`);
    return task;
  }

  async findAll(
    filters: {
      projectId?: string;
      projectIds?: string[];
      organizationId?: string;
      statusId?: string;
      assignedToId?: string;
      type?: TaskType;
      page?: number;
      limit?: number;
    },
    currentUserId?: string,
    isSuperAdmin = false,
  ): Promise<{ data: any[]; total: number }> {
    const { page = 1, limit = 50, ...where } = filters;
    const qb = this.taskRepository
      .createQueryBuilder('t')
      .where('t.parentId IS NULL');

    if (where.projectIds && where.projectIds.length > 0) {
      qb.andWhere('t.projectId IN (:...projectIds)', {
        projectIds: where.projectIds,
      });
    } else if (where.projectId) {
      qb.andWhere('t.projectId = :projectId', { projectId: where.projectId });
    }
    if (where.organizationId)
      qb.andWhere('t.organizationId = :organizationId', {
        organizationId: where.organizationId,
      });
    if (where.statusId)
      qb.andWhere('t.statusId = :statusId', { statusId: where.statusId });
    if (where.assignedToId) {
      qb.andWhere(
        't.id IN (SELECT ta."taskId" FROM task_assignees ta WHERE ta."userId" = :assignedUserId)',
        { assignedUserId: where.assignedToId },
      );
    }
    if (where.type) qb.andWhere('t.type = :type', { type: where.type });

    // Scope filtering: limit to user's accessible tasks when no project/org filter
    if (
      !where.projectId &&
      !(where.projectIds && where.projectIds.length > 0) &&
      !where.organizationId &&
      currentUserId &&
      !isSuperAdmin
    ) {
      qb.andWhere(
        '(t.createdById = :uid OR t.assignedToId = :uid OR t.id IN (SELECT ta."taskId" FROM task_assignees ta WHERE ta."userId" = :uid) OR t.projectId IN (SELECT pm."projectId" FROM project_members pm WHERE pm."userId" = :uid) OR t.projectId IN (SELECT p.id FROM projects p JOIN organization_members om ON om."organizationId" = p."organizationId" WHERE om."userId" = :uid AND om.role = :managerRole))',
        { uid: currentUserId, managerRole: OrganizationRole.MANAGER },
      );
    }

    const [tasks, total] = await qb
      .orderBy('t.position', 'ASC')
      .addOrderBy('t.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    if (tasks.length === 0) return { data: [], total };

    const taskIds = tasks.map((t) => t.id);

    // Batch query 1: assignees with user data
    const assignees = await this.taskAssigneeRepository
      .createQueryBuilder('ta')
      .leftJoinAndSelect('ta.user', 'u')
      .leftJoinAndSelect('ta.assignedBy', 'ab')
      .where('ta.taskId IN (:...taskIds)', { taskIds })
      .select([
        'ta.id',
        'ta.taskId',
        'ta.userId',
        'ta.assignedById',
        'u.id',
        'u.firstName',
        'u.lastName',
        'u.email',
        'ab.id',
        'ab.firstName',
        'ab.lastName',
      ])
      .getMany();

    const assigneesByTask = this.groupAssignees(assignees);
    const creators = await this.creatorsOf(tasks);

    // Batch query 2: subtask counts per task
    const subtaskCounts = await this.taskRepository
      .createQueryBuilder('s')
      .select('s.parentId', 'parentId')
      .addSelect('COUNT(*)::int', 'count')
      .where('s.parentId IN (:...taskIds)', { taskIds })
      .andWhere('s.deletedAt IS NULL')
      .groupBy('s.parentId')
      .getRawMany<{ parentId: string; count: number }>();

    const subtaskCountMap: Record<string, number> = {};
    for (const row of subtaskCounts) {
      subtaskCountMap[row.parentId] = Number(row.count);
    }

    // Batch query 3: comment counts per task
    const commentCounts = await this.dataSource
      .getRepository(Comment)
      .createQueryBuilder('c')
      .select('c.taskId', 'taskId')
      .addSelect('COUNT(*)::int', 'count')
      .where('c.taskId IN (:...taskIds)', { taskIds })
      .andWhere('c.deletedAt IS NULL')
      .groupBy('c.taskId')
      .getRawMany<{ taskId: string; count: number }>();

    const commentCountMap: Record<string, number> = {};
    for (const row of commentCounts) {
      commentCountMap[row.taskId] = Number(row.count);
    }

    // Batch query 4: unread comments (only if user is provided)
    const unreadMap: Record<string, boolean> = {};
    if (currentUserId) {
      // Get user's last read timestamps
      const reads = await this.dataSource
        .getRepository(TaskCommentRead)
        .createQueryBuilder('r')
        .where('r.userId = :userId', { userId: currentUserId })
        .andWhere('r.taskId IN (:...taskIds)', { taskIds })
        .getMany();

      const readMap: Record<string, Date> = {};
      for (const r of reads) {
        readMap[r.taskId] = r.lastReadAt;
      }

      // For tasks with comments, check if there are comments newer than lastReadAt
      for (const taskId of taskIds) {
        if (!commentCountMap[taskId]) continue;
        const lastRead = readMap[taskId];
        if (!lastRead) {
          // Never read → has unread
          unreadMap[taskId] = true;
        }
      }

      // Batch check for tasks that have been read before: are there newer comments?
      const readTaskIds = Object.keys(readMap).filter(
        (tid) => commentCountMap[tid],
      );
      if (readTaskIds.length > 0) {
        // Build a single batch query instead of N individual queries
        const conditions = readTaskIds.map((tid, i) => {
          return `(c."taskId" = :tid${i} AND c."createdAt" > :lr${i})`;
        });
        const params: Record<string, any> = {};
        readTaskIds.forEach((tid, i) => {
          params[`tid${i}`] = tid;
          params[`lr${i}`] = readMap[tid];
        });

        const unreadResults = await this.dataSource
          .getRepository(Comment)
          .createQueryBuilder('c')
          .select('DISTINCT c.taskId', 'taskId')
          .where(`(${conditions.join(' OR ')})`)
          .andWhere('c.deletedAt IS NULL')
          .setParameters(params)
          .getRawMany<{ taskId: string }>();

        for (const row of unreadResults) {
          unreadMap[row.taskId] = true;
        }
      }
    }

    // Fallback: also hydrate assignedTo from legacy field for compatibility
    const legacyAssigneeIds = [
      ...new Set(
        tasks
          .filter((t) => t.assignedToId && !assigneesByTask[t.id]?.length)
          .map((t) => t.assignedToId!),
      ),
    ];
    let legacyAssigneeMap: Record<string, TaskAssigneeRef> = {};
    if (legacyAssigneeIds.length > 0) {
      const users = await this.dataSource
        .getRepository(User)
        .createQueryBuilder('u')
        .select(['u.id', 'u.firstName', 'u.lastName', 'u.email'])
        .where('u.id IN (:...ids)', { ids: legacyAssigneeIds })
        .getMany();
      legacyAssigneeMap = Object.fromEntries(
        users.map((u) => [
          u.id,
          {
            id: u.id,
            firstName: u.firstName,
            lastName: u.lastName,
            email: u.email,
            assignedBy: null,
          },
        ]),
      );
    }

    const usageSummaries = await this.taskAiUsageService.getSummaries(taskIds);
    const data = tasks.map((task) => {
      const taskAssignees = assigneesByTask[task.id] || [];
      return {
        ...task,
        createdBy: creators.get(task.createdById) ?? null,
        assignees: taskAssignees,
        // Legacy compatibility
        assignedTo:
          taskAssignees[0] ||
          (task.assignedToId
            ? legacyAssigneeMap[task.assignedToId] || null
            : null),
        subtaskCount: subtaskCountMap[task.id] || 0,
        commentCount: commentCountMap[task.id] || 0,
        hasUnreadComments: !!unreadMap[task.id],
        aiUsage: usageSummaries.get(task.id),
      };
    });

    return { data, total };
  }

  async findMyTasks(userId: string, type?: TaskType): Promise<any[]> {
    const qb = this.taskRepository
      .createQueryBuilder('t')
      .where(
        '(t.id IN (SELECT ta."taskId" FROM task_assignees ta WHERE ta."userId" = :userId) OR t.assignedToId = :userId OR t.createdById = :userId)',
        { userId },
      )
      .andWhere('t.parentId IS NULL');

    if (type) qb.andWhere('t.type = :type', { type });

    const tasks = await qb
      .orderBy('t.position', 'ASC')
      .addOrderBy('t.createdAt', 'DESC')
      .getMany();
    return this.hydrateTasks(tasks);
  }

  async findDailyTasks(userId: string, date?: string): Promise<any[]> {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException(
        'Formato de fecha inválido. Use YYYY-MM-DD',
      );
    }

    const targetDate = date || new Date().toISOString().split('T')[0];

    const tasks = await this.taskRepository
      .createQueryBuilder('t')
      .where('t.type = :type', { type: TaskType.DAILY })
      .andWhere(
        '(t.id IN (SELECT ta."taskId" FROM task_assignees ta WHERE ta."userId" = :userId) OR t.assignedToId = :userId OR t.createdById = :userId)',
        { userId },
      )
      .andWhere('t.scheduledDate = :date', { date: targetDate })
      .orderBy('t.position', 'ASC')
      .getMany();
    return this.hydrateTasks(tasks);
  }

  /** Hydrate assignees for a list of tasks (reused by findMyTasks, findDailyTasks) */
  private async hydrateTasks(tasks: Task[]): Promise<any[]> {
    if (tasks.length === 0) return [];

    const taskIds = tasks.map((t) => t.id);

    const assignees = await this.taskAssigneeRepository
      .createQueryBuilder('ta')
      .leftJoinAndSelect('ta.user', 'u')
      .leftJoinAndSelect('ta.assignedBy', 'ab')
      .where('ta.taskId IN (:...taskIds)', { taskIds })
      .select([
        'ta.id',
        'ta.taskId',
        'ta.userId',
        'ta.assignedById',
        'u.id',
        'u.firstName',
        'u.lastName',
        'u.email',
        'ab.id',
        'ab.firstName',
        'ab.lastName',
      ])
      .getMany();

    const assigneesByTask = this.groupAssignees(assignees);
    const creators = await this.creatorsOf(tasks);

    const usageSummaries = await this.taskAiUsageService.getSummaries(taskIds);
    return tasks.map((task) => ({
      ...task,
      createdBy: creators.get(task.createdById) ?? null,
      assignees: assigneesByTask[task.id] || [],
      assignedTo: assigneesByTask[task.id]?.[0] || null,
      aiUsage: usageSummaries.get(task.id),
    }));
  }

  async findById(identifier: string): Promise<Task> {
    const where = isUuid(identifier)
      ? { id: identifier }
      : { systemCode: identifier };
    const task = await this.taskRepository.findOne({ where });
    if (!task) throw new NotFoundException('Tarea no encontrada');
    return task;
  }

  async findByIdWithAssignees(identifier: string): Promise<TaskWithAssignees> {
    const task = await this.findById(identifier);
    let assignees = await this.getTaskAssignees(task.id);

    // Fallback: if no assignees in join table but legacy field exists, hydrate from it
    if (assignees.length === 0 && task.assignedToId) {
      const user = await this.dataSource
        .getRepository(User)
        .createQueryBuilder('u')
        .select(['u.id', 'u.firstName', 'u.lastName', 'u.email'])
        .where('u.id = :id', { id: task.assignedToId })
        .getOne();
      if (user) {
        assignees = [
          {
            id: user.id,
            firstName: user.firstName,
            lastName: user.lastName,
            email: user.email,
            assignedBy: null,
          },
        ];
      }
    }

    const creators = await this.creatorsOf([task]);
    return {
      ...task,
      createdBy: creators.get(task.createdById) ?? null,
      assignees,
      aiUsage: await this.taskAiUsageService.getSummary(task.id),
    };
  }

  async update(
    identifier: string,
    dto: UpdateTaskDto,
    currentUser?: User,
  ): Promise<TaskWithAssignees> {
    const task = await this.findById(identifier);
    const id = task.id;
    const originalTitle = task.title;
    const oldStatusId = task.statusId;

    if (dto.statusId && dto.statusId !== task.statusId) {
      const newStatus = await this.taskStatusesService.findById(dto.statusId);
      if (newStatus.isCompleted) {
        task.completedAt = new Date();
      } else {
        task.completedAt = null;
      }
    }

    // Handle assignedToIds
    const oldAssignees =
      dto.assignedToIds !== undefined ? await this.getTaskAssignees(id) : [];
    const oldAssigneeIds = oldAssignees.map((a) => a.id);
    // People who stay keep who assigned them; new ones are assigned by the editor.
    const oldAssigners = new Map(
      oldAssignees.map((a) => [a.id, a.assignedBy?.id ?? null]),
    );

    // CW-40: Wrap assignee update + task save in a transaction
    if (dto.assignedToIds !== undefined) {
      // Validate subtask restriction
      if (task.parentId) {
        await this.validateSubtaskAssignees(task.parentId, dto.assignedToIds);
      }
      // Sync legacy field to keep single-assignee column in sync
      dto.assignedToId = dto.assignedToIds[0] ?? null;
    }

    // Remove assignedToIds from dto before saving to task table
    const { assignedToIds: assignedToIdsFromDto, ...taskDto } = dto;
    Object.assign(task, taskDto);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    let savedTask: Task;
    try {
      if (assignedToIdsFromDto !== undefined) {
        await queryRunner.manager.delete(TaskAssignee, { taskId: id });
        if (assignedToIdsFromDto.length > 0) {
          const entities = assignedToIdsFromDto.map((userId) =>
            this.taskAssigneeRepository.create({
              taskId: id,
              userId,
              assignedById: oldAssigners.has(userId)
                ? (oldAssigners.get(userId) ?? null)
                : (currentUser?.id ?? null),
            }),
          );
          await queryRunner.manager.save(TaskAssignee, entities);
        }
      }
      savedTask = await queryRunner.manager.save(Task, task);
      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }

    const assignees = await this.getTaskAssignees(id);

    // Emit notification events
    const taskTitle = savedTask.title || originalTitle;
    if (currentUser) {
      const actorName = `${currentUser.firstName} ${currentUser.lastName}`;

      // Emit task.assigned / task.unassigned for assignee changes
      if (dto.assignedToIds !== undefined) {
        const oldSet = new Set(oldAssigneeIds);
        const newSet = new Set(dto.assignedToIds);

        // New assignees
        for (const uid of dto.assignedToIds) {
          if (!oldSet.has(uid) && uid !== currentUser.id) {
            this.eventEmitter.emit('task.assigned', {
              taskId: id,
              projectId: savedTask.projectId || undefined,
              taskTitle,
              taskPriority: savedTask.priority || task.priority,
              assignedToId: uid,
              assignedByName: actorName,
            });
          }
        }

        // Removed assignees
        for (const uid of oldAssigneeIds) {
          if (!newSet.has(uid) && uid !== currentUser.id) {
            this.eventEmitter.emit('task.unassigned', {
              taskId: id,
              projectId: savedTask.projectId || undefined,
              taskTitle,
              taskPriority: savedTask.priority || task.priority,
              unassignedUserId: uid,
              unassignedByName: actorName,
            });
          }
        }
      }

      // Emit task.status_changed / task.completed
      if (dto.statusId && dto.statusId !== oldStatusId) {
        const assigneeIds = assignees.map((a) => a.id);
        const [oldStatus, newStatus] = await Promise.all([
          oldStatusId
            ? this.taskStatusesService.findById(oldStatusId).catch(() => null)
            : null,
          this.taskStatusesService.findById(dto.statusId),
        ]);

        this.eventEmitter.emit('task.status_changed', {
          taskId: id,
          projectId: savedTask.projectId || undefined,
          taskTitle,
          taskPriority: savedTask.priority || task.priority,
          oldStatusName: oldStatus?.name || 'Sin estado',
          newStatusName: newStatus.name,
          changedByName: actorName,
          assigneeIds,
          changedById: currentUser.id,
        });

        if (newStatus.isCompleted) {
          this.eventEmitter.emit('task.completed', {
            taskId: id,
            projectId: savedTask.projectId || undefined,
            taskTitle,
            taskPriority: savedTask.priority || task.priority,
            completedByName: actorName,
            assigneeIds,
            completedById: currentUser.id,
          });
        }
      }
    }

    const creators = await this.creatorsOf([savedTask]);
    return {
      ...savedTask,
      createdBy: creators.get(savedTask.createdById) ?? null,
      assignees,
    };
  }

  async remove(identifier: string): Promise<void> {
    const task = await this.findById(identifier);
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      // Requirement links of the task and its direct subtasks go away with
      // them, so no link points to a deleted task (RNF-R06).
      await queryRunner.manager.query(
        `DELETE FROM "task_requirements"
          WHERE "taskId" = $1
             OR "taskId" IN (SELECT "id" FROM "tasks" WHERE "parentId" = $1)`,
        [task.id],
      );
      // CW-41: Soft-delete direct subtasks before soft-deleting parent
      await queryRunner.manager.softDelete(Task, { parentId: task.id });
      await queryRunner.manager.softDelete(Task, task.id);
      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async getSubtasks(identifier: string): Promise<any[]> {
    const parent = await this.findById(identifier);
    const subtasks = await this.taskRepository.find({
      where: { parentId: parent.id },
      order: { position: 'ASC' },
    });

    if (subtasks.length === 0) return [];

    // Hydrate assignees for subtasks
    const subtaskIds = subtasks.map((s) => s.id);
    const assignees = await this.taskAssigneeRepository.find({
      where: { taskId: In(subtaskIds) },
      relations: ['user', 'assignedBy'],
    });

    const assigneesByTask = this.groupAssignees(assignees);
    const creators = await this.creatorsOf(subtasks);

    return subtasks.map((sub) => ({
      ...sub,
      createdBy: creators.get(sub.createdById) ?? null,
      assignees: assigneesByTask[sub.id] || [],
    }));
  }

  async createSubtask(
    identifier: string,
    dto: CreateTaskDto,
    user: User,
  ): Promise<Task> {
    const parent = await this.findById(identifier);
    const parentId = parent.id;

    // Validate subtask assignees
    const assignedToIds =
      dto.assignedToIds || (dto.assignedToId ? [dto.assignedToId] : []);
    if (assignedToIds.length > 0) {
      await this.validateSubtaskAssignees(parentId, assignedToIds);
    }

    const subtask = await this.create(
      {
        ...dto,
        parentId,
        projectId: dto.projectId ?? parent.projectId ?? undefined,
        organizationId:
          dto.organizationId ?? parent.organizationId ?? undefined,
      },
      user,
    );

    // Emit subtask.created to parent task assignees
    const parentAssignees = await this.getTaskAssignees(parentId);
    if (parentAssignees.length > 0) {
      this.eventEmitter.emit('subtask.created', {
        parentTaskId: parentId,
        projectId: subtask.projectId || undefined,
        parentTaskTitle: parent.title,
        subtaskTitle: subtask.title,
        taskPriority: subtask.priority,
        createdByName: `${user.firstName} ${user.lastName}`,
        createdById: user.id,
        assigneeIds: parentAssignees.map((a) => a.id),
      });
    }

    return subtask;
  }

  async bulkUpdatePositions(
    items: BulkPositionItemDto[],
  ): Promise<{ updated: number }> {
    // Batch-load all unique statuses BEFORE the transaction loop (avoids N+1)
    const uniqueStatusIds = [
      ...new Set(items.filter((i) => i.statusId).map((i) => i.statusId!)),
    ];
    const statusMap = new Map<
      string,
      import('../task-statuses/entities/task-status.entity').TaskStatus
    >();
    if (uniqueStatusIds.length > 0) {
      const statuses =
        await this.taskStatusesService.findByIds(uniqueStatusIds);
      statuses.forEach((s) => statusMap.set(s.id, s));
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      let updated = 0;
      for (const item of items) {
        const updateData: Partial<Task> = { position: item.position };

        if (item.statusId) {
          updateData.statusId = item.statusId;
          const newStatus = statusMap.get(item.statusId);
          if (!newStatus) {
            throw new NotFoundException(
              `Estado no encontrado: ${item.statusId}`,
            );
          }
          updateData.completedAt = newStatus.isCompleted ? new Date() : null;
        }

        await queryRunner.manager.update(Task, item.id, updateData);
        updated++;
      }

      await queryRunner.commitTransaction();
      this.logger.log(`Bulk update: ${updated} tareas actualizadas`);
      return { updated };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Batch-verify edit access for multiple task IDs.
   * Loads all tasks in ONE query, verifies they belong to the same project,
   * and checks user's project membership ONCE.
   */
  async verifyBulkEditAccess(
    taskIds: string[],
    userId: string,
    isSuperAdmin = false,
    boundProjectId?: string,
  ): Promise<void> {
    if (isSuperAdmin || taskIds.length === 0) return;

    const tasks = await this.taskRepository.findBy({ id: In(taskIds) });
    if (tasks.length !== taskIds.length) {
      const foundIds = new Set(tasks.map((t) => t.id));
      const missing = taskIds.find((id) => !foundIds.has(id));
      throw new NotFoundException(`Tarea no encontrada: ${missing}`);
    }

    // Group by projectId to check access per project (bulk ops usually share one)
    const projectIds = [
      ...new Set(tasks.map((t) => t.projectId).filter(Boolean)),
    ] as string[];

    if (
      boundProjectId &&
      (projectIds.length !== 1 || projectIds[0] !== boundProjectId)
    ) {
      throw new ForbiddenException('Acceso al proyecto denegado');
    }

    // For tasks without projectId, verify creator
    const personalTasks = tasks.filter((t) => !t.projectId);
    for (const task of personalTasks) {
      if (task.createdById !== userId) {
        throw new ForbiddenException('No tienes acceso a esta tarea');
      }
    }

    // For project tasks, check membership + edit permission ONCE per project
    for (const projectId of projectIds) {
      const role = await this.projectsService.getMemberRole(projectId, userId);
      const projectTasks = tasks.filter((t) => t.projectId === projectId);
      for (const task of projectTasks) {
        const isCreator = task.createdById === userId;
        if (!canEditTask(role, isCreator)) {
          throw new ForbiddenException(
            'No tienes permisos para editar esta tarea',
          );
        }
      }
    }
  }

  // ── Access verification ──

  async verifyTaskAccess(
    taskId: string,
    userId: string,
    isSuperAdmin = false,
    boundProjectId?: string,
  ): Promise<Task> {
    const task = await this.findById(taskId);
    this.assertBoundProject(task.projectId, boundProjectId);
    if (isSuperAdmin) return task;
    if (task.createdById === userId) return task;
    if (task.assignedToId === userId) return task;
    const isAssignee = await this.taskAssigneeRepository.findOne({
      where: { taskId: task.id, userId },
    });
    if (isAssignee) return task;
    if (task.projectId) {
      const isMember = await this.projectsService.isMember(
        task.projectId,
        userId,
      );
      if (isMember) return task;
    }
    throw new ForbiddenException('No tienes acceso a esta tarea');
  }

  async verifyProjectAccess(
    projectId: string,
    userId: string,
    isSuperAdmin = false,
  ): Promise<void> {
    await this.projectsService.verifyMemberAccess(
      projectId,
      userId,
      isSuperAdmin,
    );
  }

  async verifyOrganizationAccess(
    organizationId: string,
    userId: string,
    isSuperAdmin = false,
  ): Promise<void> {
    await this.organizationsService.verifyMemberAccess(
      organizationId,
      userId,
      isSuperAdmin,
    );
  }

  async verifyTaskCreateAccess(
    projectId: string | null,
    userId: string,
    isSuperAdmin = false,
  ): Promise<void> {
    if (isSuperAdmin || !projectId) return;
    const role = await this.projectsService.getMemberRole(projectId, userId);
    if (!canCreateTask(role)) {
      throw new ForbiddenException(
        'No tienes permisos para crear tareas en este proyecto',
      );
    }
  }

  async verifyTaskEditAccess(
    taskId: string,
    userId: string,
    isSuperAdmin = false,
    boundProjectId?: string,
  ): Promise<Task> {
    const task = await this.findById(taskId);
    this.assertBoundProject(task.projectId, boundProjectId);
    if (isSuperAdmin) return task;
    if (!task.projectId) {
      if (task.createdById !== userId)
        throw new ForbiddenException('No tienes acceso a esta tarea');
      return task;
    }
    const role = await this.projectsService.getMemberRole(
      task.projectId,
      userId,
    );
    const isCreator = task.createdById === userId;
    if (!canEditTask(role, isCreator)) {
      throw new ForbiddenException('No tienes permisos para editar esta tarea');
    }
    return task;
  }

  async verifyTaskDeleteAccess(
    taskId: string,
    userId: string,
    isSuperAdmin = false,
    boundProjectId?: string,
  ): Promise<Task> {
    const task = await this.findById(taskId);
    this.assertBoundProject(task.projectId, boundProjectId);
    if (isSuperAdmin) return task;
    if (!task.projectId) {
      if (task.createdById !== userId)
        throw new ForbiddenException('No tienes acceso a esta tarea');
      return task;
    }
    const role = await this.projectsService.getMemberRole(
      task.projectId,
      userId,
    );
    if (!canDeleteTask(role, task.createdById === userId)) {
      throw new ForbiddenException(
        'No tienes permisos para eliminar tareas en este proyecto',
      );
    }
    return task;
  }

  // ── Helpers ──

  private assertBoundProject(
    taskProjectId: string | null,
    boundProjectId?: string,
  ): void {
    if (boundProjectId && taskProjectId !== boundProjectId) {
      throw new ForbiddenException('Acceso al proyecto denegado');
    }
  }

  async getTaskAssignees(taskId: string): Promise<TaskAssigneeRef[]> {
    const assignees = await this.taskAssigneeRepository.find({
      where: { taskId },
      relations: ['user', 'assignedBy'],
    });
    return assignees.filter((a) => a.user).map((a) => this.toAssigneeRef(a));
  }

  /** An assignee as tasks show it: the person, and who assigned them. */
  private toAssigneeRef(a: TaskAssignee): TaskAssigneeRef {
    return {
      id: a.user!.id,
      firstName: a.user!.firstName,
      lastName: a.user!.lastName,
      email: a.user!.email,
      assignedBy: a.assignedBy ? this.toPersonRef(a.assignedBy) : null,
    };
  }

  private toPersonRef(
    u: Pick<User, 'id' | 'firstName' | 'lastName'>,
  ): PersonRef {
    return { id: u.id, firstName: u.firstName, lastName: u.lastName };
  }

  private groupAssignees(
    assignees: TaskAssignee[],
  ): Record<string, TaskAssigneeRef[]> {
    const byTask: Record<string, TaskAssigneeRef[]> = {};
    for (const a of assignees) {
      if (!byTask[a.taskId]) byTask[a.taskId] = [];
      if (a.user) byTask[a.taskId].push(this.toAssigneeRef(a));
    }
    return byTask;
  }

  /** Who created each task, by user id, in one query. */
  private async creatorsOf(
    tasks: Pick<Task, 'createdById'>[],
  ): Promise<Map<string, PersonRef>> {
    const ids = [...new Set(tasks.map((t) => t.createdById).filter(Boolean))];
    if (ids.length === 0) return new Map();
    const users = await this.dataSource
      .getRepository(User)
      .createQueryBuilder('u')
      .select(['u.id', 'u.firstName', 'u.lastName'])
      .where('u.id IN (:...ids)', { ids })
      .getMany();
    return new Map(users.map((u) => [u.id, this.toPersonRef(u)]));
  }

  private async saveAssignees(
    taskId: string,
    userIds: string[],
    assignedById: string | null,
  ): Promise<void> {
    // Delete existing and re-insert
    await this.taskAssigneeRepository.delete({ taskId });

    if (userIds.length > 0) {
      const entities = userIds.map((userId) =>
        this.taskAssigneeRepository.create({ taskId, userId, assignedById }),
      );
      await this.taskAssigneeRepository.save(entities);
    }
  }

  private async validateSubtaskAssignees(
    parentId: string,
    assigneeIds: string[],
  ): Promise<void> {
    if (assigneeIds.length === 0) return;

    const parentAssignees = await this.taskAssigneeRepository.find({
      where: { taskId: parentId },
    });

    // If parent has no assignees, allow any assignment
    if (parentAssignees.length === 0) return;

    const parentUserIds = new Set(parentAssignees.map((a) => a.userId));
    const invalid = assigneeIds.filter((id) => !parentUserIds.has(id));

    if (invalid.length > 0) {
      throw new BadRequestException(
        'Los asignados de la subtarea deben ser asignados de la tarea padre',
      );
    }
  }
}
