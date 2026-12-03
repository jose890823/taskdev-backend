import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { Task, TaskPriority } from '../tasks/entities/task.entity';
import { Project } from '../projects/entities/project.entity';
import { ProjectModule } from '../project-modules/entities/project-module.entity';
import { ProjectRole } from '../projects/entities/project-member.entity';
import { ProjectsService } from '../projects/projects.service';
import { ActivityService } from '../activity/activity.service';
import { ActivityType } from '../activity/entities/activity-log.entity';
import {
  Requirement,
  RequirementStatus,
  RequirementType,
} from './entities/requirement.entity';
import { TaskRequirement } from './entities/task-requirement.entity';
import { Note } from './entities/note.entity';
import {
  EMPTY_PROGRESS,
  RequirementsService,
  buildProgress,
} from './requirements.service';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT = '22222222-2222-4222-8222-222222222222';

function makeUser(id = 'user-1', superAdmin = false): User {
  return { id, isSuperAdmin: () => superAdmin } as unknown as User;
}

function makeRequirement(overrides: Partial<Requirement> = {}): Requirement {
  return {
    id: 'req-1',
    projectId: PROJECT,
    moduleId: null,
    code: 'RF-01',
    type: RequirementType.FUNCTIONAL,
    title: 'Titulo',
    description: null,
    acceptanceCriteria: null,
    priority: TaskPriority.MEDIUM,
    status: RequirementStatus.DRAFT,
    position: 0,
    createdById: 'user-1',
    createdAt: new Date('2026-12-03T10:00:00Z'),
    updatedAt: new Date('2026-12-03T10:00:00Z'),
    deletedAt: null,
    ...overrides,
  } as Requirement;
}

const uniqueViolation = () =>
  Object.assign(new Error('duplicate key'), { code: '23505' });

describe('RequirementsService', () => {
  let service: RequirementsService;

  const requirementRepository = {
    create: jest.fn((data: Partial<Requirement>) => ({ ...data })),
    save: jest.fn(),
    find: jest.fn(),
    findOne: jest.fn(),
    exists: jest.fn(),
    count: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const linkRepository = { delete: jest.fn() };
  const noteRepository = { count: jest.fn() };
  const taskRepository = { find: jest.fn() };
  const projectRepository = { exists: jest.fn() };
  const moduleRepository = { exists: jest.fn() };
  const projectsService = {
    verifyMemberAccess: jest.fn(),
    getMemberRole: jest.fn(),
  };
  const activityService = { log: jest.fn() };
  const manager = {
    find: jest.fn(),
    save: jest.fn(),
    delete: jest.fn(),
    softDelete: jest.fn(),
    update: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const dataSource = {
    query: jest.fn(),
    transaction: jest.fn((work: (m: typeof manager) => unknown) =>
      work(manager),
    ),
  };

  const insertExecute = jest.fn();
  const insertBuilder = {
    insert: () => insertBuilder,
    into: () => insertBuilder,
    values: jest.fn(() => insertBuilder),
    orIgnore: () => insertBuilder,
    execute: insertExecute,
  };

  /** Query builder for nextPosition (getRawOne) and lists (getMany). */
  function mockQueryBuilder(result: {
    max?: number | null;
    rows?: Requirement[];
  }) {
    const qb = {
      select: () => qb,
      where: () => qb,
      andWhere: jest.fn(() => qb),
      innerJoin: () => qb,
      orderBy: () => qb,
      addOrderBy: () => qb,
      getRawOne: jest.fn().mockResolvedValue({ max: result.max ?? null }),
      getMany: jest.fn().mockResolvedValue(result.rows ?? []),
    };
    requirementRepository.createQueryBuilder.mockReturnValue(qb);
    return qb;
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    requirementRepository.create.mockImplementation(
      (data: Partial<Requirement>) => ({ ...data }),
    );
    requirementRepository.save.mockImplementation((r: Requirement) =>
      Promise.resolve({ ...r, id: r.id ?? 'req-new' }),
    );
    requirementRepository.exists.mockResolvedValue(false);
    projectRepository.exists.mockResolvedValue(true);
    moduleRepository.exists.mockResolvedValue(true);
    projectsService.getMemberRole.mockResolvedValue(ProjectRole.MEMBER);
    dataSource.query.mockResolvedValue([]);
    dataSource.transaction.mockImplementation(
      (work: (m: typeof manager) => unknown) => work(manager),
    );
    manager.createQueryBuilder.mockReturnValue(insertBuilder);
    manager.find.mockResolvedValue([]);
    mockQueryBuilder({});

    const module = await Test.createTestingModule({
      providers: [
        RequirementsService,
        {
          provide: getRepositoryToken(Requirement),
          useValue: requirementRepository,
        },
        {
          provide: getRepositoryToken(TaskRequirement),
          useValue: linkRepository,
        },
        { provide: getRepositoryToken(Note), useValue: noteRepository },
        { provide: getRepositoryToken(Task), useValue: taskRepository },
        { provide: getRepositoryToken(Project), useValue: projectRepository },
        {
          provide: getRepositoryToken(ProjectModule),
          useValue: moduleRepository,
        },
        { provide: ProjectsService, useValue: projectsService },
        { provide: ActivityService, useValue: activityService },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    service = module.get(RequirementsService);
  });

  // ── Progress ──

  describe('buildProgress', () => {
    it('reports "sin tareas" (null percent) when nothing is linked', () => {
      expect(buildProgress(0, 0)).toEqual(EMPTY_PROGRESS);
    });

    it.each([
      [4, 0, 0, false],
      [4, 1, 25, false],
      [3, 1, 33, false],
      [3, 2, 66, false],
      [200, 199, 99, false],
      [4, 4, 100, true],
      [1, 1, 100, true],
    ])(
      '%i linked, %i completed → %i%% (fully completed: %s)',
      (total, completed, percent, full) => {
        expect(buildProgress(total, completed)).toEqual({
          totalTasks: total,
          completedTasks: completed,
          percent,
          hasTasks: true,
          isFullyCompleted: full,
        });
      },
    );

    it('clamps inconsistent counts', () => {
      expect(buildProgress(2, 5).percent).toBe(100);
      expect(buildProgress(2, -1).percent).toBe(0);
    });
  });

  // ── Access ──

  describe('access rules', () => {
    it.each([ProjectRole.OWNER, ProjectRole.ADMIN, ProjectRole.MEMBER])(
      '%s can write',
      async (role) => {
        projectsService.getMemberRole.mockResolvedValue(role);
        await expect(
          service.assertCanWrite(PROJECT, makeUser()),
        ).resolves.toBeUndefined();
      },
    );

    it('viewer cannot write', async () => {
      projectsService.getMemberRole.mockResolvedValue(ProjectRole.VIEWER);
      await expect(service.assertCanWrite(PROJECT, makeUser())).rejects.toThrow(
        'No tienes permisos para gestionar requisitos en este proyecto',
      );
    });

    it('non member cannot write', async () => {
      projectsService.getMemberRole.mockResolvedValue(null);
      await expect(service.assertCanWrite(PROJECT, makeUser())).rejects.toThrow(
        'No tienes acceso a este proyecto',
      );
    });

    it('super admin writes without membership', async () => {
      await service.assertCanWrite(PROJECT, makeUser('admin', true));
      expect(projectsService.getMemberRole).not.toHaveBeenCalled();
    });

    it.each([ProjectRole.MEMBER, ProjectRole.VIEWER])(
      '%s cannot delete',
      async (role) => {
        projectsService.getMemberRole.mockResolvedValue(role);
        await expect(
          service.assertCanDelete(PROJECT, makeUser()),
        ).rejects.toThrow(ForbiddenException);
      },
    );

    it.each([ProjectRole.OWNER, ProjectRole.ADMIN])(
      '%s can delete',
      async (role) => {
        projectsService.getMemberRole.mockResolvedValue(role);
        await expect(
          service.assertCanDelete(PROJECT, makeUser()),
        ).resolves.toBeUndefined();
      },
    );

    it('reading delegates to project membership', async () => {
      await service.assertCanRead(PROJECT, makeUser('u', false));
      expect(projectsService.verifyMemberAccess).toHaveBeenCalledWith(
        PROJECT,
        'u',
        false,
      );
    });
  });

  // ── create ──

  describe('create', () => {
    const dto = {
      type: RequirementType.FUNCTIONAL,
      title: '  Emitir facturas ',
    };

    it('normalizes an explicit code and trims the title', async () => {
      const result = await service.create(
        PROJECT,
        { ...dto, code: ' rf-11 ' },
        makeUser(),
      );

      expect(result).toMatchObject({
        code: 'RF-11',
        title: 'Emitir facturas',
        status: RequirementStatus.DRAFT,
        priority: TaskPriority.MEDIUM,
        progress: EMPTY_PROGRESS,
      });
      expect(activityService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          type: ActivityType.REQUIREMENT_CREATED,
          projectId: PROJECT,
        }),
      );
    });

    it('rejects a malformed code', async () => {
      await expect(
        service.create(PROJECT, { ...dto, code: 'RF 11' }, makeUser()),
      ).rejects.toThrow(BadRequestException);
      expect(requirementRepository.save).not.toHaveBeenCalled();
    });

    it('rejects a code already used in the project', async () => {
      requirementRepository.exists.mockResolvedValue(true);
      await expect(
        service.create(PROJECT, { ...dto, code: 'RF-11' }, makeUser()),
      ).rejects.toThrow(
        'Ya existe un requisito con el codigo RF-11 en este proyecto',
      );
    });

    it('maps a concurrent unique violation to 409', async () => {
      requirementRepository.save.mockRejectedValueOnce(uniqueViolation());
      await expect(
        service.create(PROJECT, { ...dto, code: 'RF-11' }, makeUser()),
      ).rejects.toThrow(ConflictException);
    });

    it('generates the next code from every used code, deleted ones included', async () => {
      requirementRepository.find.mockResolvedValue([
        { code: 'RF-01' },
        { code: 'RF-04' },
        { code: 'RNF-09' },
      ]);

      const result = await service.create(PROJECT, dto, makeUser());

      expect(result.code).toBe('RF-05');
      expect(requirementRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({ withDeleted: true }),
      );
    });

    it('retries code generation after a concurrent insert', async () => {
      requirementRepository.find
        .mockResolvedValueOnce([{ code: 'RF-01' }])
        .mockResolvedValueOnce([{ code: 'RF-01' }, { code: 'RF-02' }]);
      requirementRepository.save.mockRejectedValueOnce(uniqueViolation());

      const result = await service.create(PROJECT, dto, makeUser());

      expect(result.code).toBe('RF-03');
      expect(requirementRepository.save).toHaveBeenCalledTimes(2);
    });

    it('gives up with 409 after repeated conflicts', async () => {
      requirementRepository.find.mockResolvedValue([]);
      requirementRepository.save.mockRejectedValue(uniqueViolation());

      await expect(service.create(PROJECT, dto, makeUser())).rejects.toThrow(
        'No se pudo generar un codigo unico, intentalo de nuevo',
      );
      expect(requirementRepository.save).toHaveBeenCalledTimes(3);
    });

    it('appends at the end when no position is given', async () => {
      mockQueryBuilder({ max: 6 });
      const result = await service.create(
        PROJECT,
        { ...dto, code: 'RF-20' },
        makeUser(),
      );
      expect(result.position).toBe(7);
    });

    it('rejects a module from another project', async () => {
      moduleRepository.exists.mockResolvedValue(false);
      await expect(
        service.create(
          PROJECT,
          { ...dto, moduleId: '33333333-3333-4333-8333-333333333333' },
          makeUser(),
        ),
      ).rejects.toThrow('El modulo no existe en este proyecto');
    });

    it('returns 404 for a missing project', async () => {
      projectRepository.exists.mockResolvedValue(false);
      await expect(
        service.create(PROJECT, dto, makeUser('a', true)),
      ).rejects.toThrow(NotFoundException);
    });

    it('checks permissions before touching anything', async () => {
      projectsService.getMemberRole.mockResolvedValue(ProjectRole.VIEWER);
      await expect(service.create(PROJECT, dto, makeUser())).rejects.toThrow(
        ForbiddenException,
      );
      expect(requirementRepository.save).not.toHaveBeenCalled();
    });
  });

  // ── update ──

  describe('update', () => {
    it('logs completion only when the status becomes done', async () => {
      const requirement = makeRequirement({ status: RequirementStatus.ACTIVE });
      await service.update(
        requirement,
        { status: RequirementStatus.DONE },
        makeUser(),
      );
      expect(activityService.log).toHaveBeenCalledWith(
        expect.objectContaining({ type: ActivityType.REQUIREMENT_COMPLETED }),
      );

      activityService.log.mockClear();
      await service.update(
        makeRequirement({ status: RequirementStatus.DONE }),
        { title: 'Otro' },
        makeUser(),
      );
      expect(activityService.log).not.toHaveBeenCalled();
    });

    it('marks done regardless of progress (manual, T-03)', async () => {
      const result = await service.update(
        makeRequirement(),
        { status: RequirementStatus.DONE },
        makeUser(),
      );
      expect(result.status).toBe(RequirementStatus.DONE);
      expect(result.progress.hasTasks).toBe(false);
    });

    it('clears nullable fields with null', async () => {
      const result = await service.update(
        makeRequirement({
          description: 'x',
          acceptanceCriteria: 'y',
          moduleId: '44444444-4444-4444-8444-444444444444',
        }),
        { description: null, acceptanceCriteria: null, moduleId: null },
        makeUser(),
      );
      expect(result).toMatchObject({
        description: null,
        acceptanceCriteria: null,
        moduleId: null,
      });
    });

    it('keeps the same code without a uniqueness lookup', async () => {
      await service.update(makeRequirement(), { code: 'rf-01' }, makeUser());
      expect(requirementRepository.exists).not.toHaveBeenCalled();
    });

    it('rejects a new code already in use', async () => {
      requirementRepository.exists.mockResolvedValue(true);
      await expect(
        service.update(makeRequirement(), { code: 'RF-02' }, makeUser()),
      ).rejects.toThrow(ConflictException);
    });

    it('returns current progress', async () => {
      dataSource.query.mockResolvedValue([
        { requirementId: 'req-1', total: '4', completed: '3' },
      ]);
      const result = await service.update(
        makeRequirement(),
        { title: 'Nuevo' },
        makeUser(),
      );
      expect(result.progress).toMatchObject({ totalTasks: 4, percent: 75 });
    });
  });

  // ── remove / reorder ──

  describe('remove', () => {
    it('removes links and soft deletes in one transaction', async () => {
      projectsService.getMemberRole.mockResolvedValue(ProjectRole.ADMIN);
      await service.remove(makeRequirement(), makeUser());

      expect(manager.delete).toHaveBeenCalledWith(TaskRequirement, {
        requirementId: 'req-1',
      });
      expect(manager.softDelete).toHaveBeenCalledWith(Requirement, {
        id: 'req-1',
      });
    });

    it('members cannot delete', async () => {
      await expect(
        service.remove(makeRequirement(), makeUser()),
      ).rejects.toThrow(ForbiddenException);
      expect(manager.delete).not.toHaveBeenCalled();
    });
  });

  describe('reorder', () => {
    it('rejects ids outside the project', async () => {
      requirementRepository.find.mockResolvedValue([{ id: 'a' }]);
      await expect(
        service.reorder(PROJECT, ['a', 'b'], makeUser()),
      ).rejects.toThrow(BadRequestException);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('stores the list index as position', async () => {
      requirementRepository.find.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
      await service.reorder(PROJECT, ['b', 'a'], makeUser());
      expect(manager.update).toHaveBeenNthCalledWith(
        1,
        Requirement,
        { id: 'b' },
        { position: 0 },
      );
      expect(manager.update).toHaveBeenNthCalledWith(
        2,
        Requirement,
        { id: 'a' },
        { position: 1 },
      );
    });
  });

  // ── links ──

  describe('linkTasks', () => {
    it('links new tasks and reports the ones already linked', async () => {
      taskRepository.find.mockResolvedValue([
        { id: 't1', projectId: PROJECT },
        { id: 't2', projectId: PROJECT },
      ]);
      manager.find.mockResolvedValue([
        { requirementId: 'req-1', taskId: 't2' },
      ]);
      dataSource.query.mockResolvedValue([
        { requirementId: 'req-1', total: 2, completed: 1 },
      ]);

      const result = await service.linkTasks(
        makeRequirement(),
        ['t1', 't2'],
        makeUser(),
      );

      expect(result).toEqual({
        requirementId: 'req-1',
        linkedTaskIds: ['t1'],
        alreadyLinkedTaskIds: ['t2'],
        progress: buildProgress(2, 1),
      });
      expect(insertBuilder.values).toHaveBeenCalledWith([
        { requirementId: 'req-1', taskId: 't1', createdById: 'user-1' },
      ]);
      expect(activityService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          type: ActivityType.REQUIREMENT_TASK_LINKED,
          taskId: 't1',
        }),
      );
    });

    it('does nothing (no insert, no activity) when all are already linked', async () => {
      taskRepository.find.mockResolvedValue([{ id: 't1', projectId: PROJECT }]);
      manager.find.mockResolvedValue([
        { requirementId: 'req-1', taskId: 't1' },
      ]);

      const result = await service.linkTasks(
        makeRequirement(),
        ['t1'],
        makeUser(),
      );

      expect(result.linkedTaskIds).toEqual([]);
      expect(insertExecute).not.toHaveBeenCalled();
      expect(activityService.log).not.toHaveBeenCalled();
    });

    it('ignores requirement status (discarded and done link freely)', async () => {
      taskRepository.find.mockResolvedValue([{ id: 't1', projectId: PROJECT }]);
      for (const status of [
        RequirementStatus.DISCARDED,
        RequirementStatus.DONE,
      ]) {
        await expect(
          service.linkTasks(makeRequirement({ status }), ['t1'], makeUser()),
        ).resolves.toMatchObject({ linkedTaskIds: ['t1'] });
      }
    });

    it('lists missing (or deleted) tasks with 404', async () => {
      taskRepository.find.mockResolvedValue([{ id: 't1', projectId: PROJECT }]);
      await expect(
        service.linkTasks(makeRequirement(), ['t1', 't9'], makeUser()),
      ).rejects.toThrow('Tareas no encontradas: t9');
    });

    it('rejects tasks of another project', async () => {
      taskRepository.find.mockResolvedValue([
        { id: 't1', projectId: OTHER_PROJECT },
      ]);
      await expect(
        service.linkTasks(makeRequirement(), ['t1'], makeUser()),
      ).rejects.toThrow(
        'Solo se pueden vincular tareas del mismo proyecto que el requisito',
      );
    });

    it('viewers cannot link', async () => {
      projectsService.getMemberRole.mockResolvedValue(ProjectRole.VIEWER);
      await expect(
        service.linkTasks(makeRequirement(), ['t1'], makeUser()),
      ).rejects.toThrow(ForbiddenException);
      expect(taskRepository.find).not.toHaveBeenCalled();
    });
  });

  describe('unlinkTask', () => {
    it('is idempotent: unlinking twice is not an error', async () => {
      linkRepository.delete.mockResolvedValueOnce({ affected: 1 });
      linkRepository.delete.mockResolvedValueOnce({ affected: 0 });

      const first = await service.unlinkTask(
        makeRequirement(),
        't1',
        makeUser(),
      );
      const second = await service.unlinkTask(
        makeRequirement(),
        't1',
        makeUser(),
      );

      expect(first.unlinked).toBe(true);
      expect(second.unlinked).toBe(false);
      expect(activityService.log).toHaveBeenCalledTimes(1);
      expect(second.progress).toEqual(EMPTY_PROGRESS);
    });
  });

  describe('task side', () => {
    const personalTask = { id: 't1', projectId: null } as Task;

    it('personal tasks cannot be linked', async () => {
      await expect(
        service.linkRequirementsToTask(personalTask, ['r1'], makeUser()),
      ).rejects.toThrow(
        'Solo las tareas de un proyecto pueden vincularse a requisitos',
      );
    });

    it('rejects requirements from another project', async () => {
      requirementRepository.find.mockResolvedValue([
        { id: 'r1', projectId: OTHER_PROJECT, code: 'RF-01' },
      ]);
      await expect(
        service.linkRequirementsToTask(
          { id: 't1', projectId: PROJECT } as Task,
          ['r1'],
          makeUser(),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('links one activity entry per newly linked requirement', async () => {
      requirementRepository.find.mockResolvedValue([
        { id: 'r1', projectId: PROJECT, code: 'RF-01' },
        { id: 'r2', projectId: PROJECT, code: 'RNF-01' },
      ]);
      const result = await service.linkRequirementsToTask(
        { id: 't1', projectId: PROJECT } as Task,
        ['r1', 'r2'],
        makeUser(),
      );
      expect(result.linkedRequirementIds).toEqual(['r1', 'r2']);
      expect(activityService.log).toHaveBeenCalledTimes(2);
    });

    it('unlinks idempotently even if the requirement no longer exists', async () => {
      linkRepository.delete.mockResolvedValue({ affected: 0 });
      await expect(
        service.unlinkRequirementFromTask(
          { id: 't1', projectId: PROJECT } as Task,
          'gone',
          makeUser(),
        ),
      ).resolves.toEqual({
        taskId: 't1',
        requirementId: 'gone',
        unlinked: false,
      });
    });
  });

  // ── list filters ──

  describe('findByProject progress filters', () => {
    const rows = [
      makeRequirement({ id: 'none' }),
      makeRequirement({ id: 'half' }),
      makeRequirement({ id: 'full' }),
    ];

    beforeEach(() => {
      mockQueryBuilder({ rows });
      dataSource.query.mockResolvedValue([
        { requirementId: 'half', total: 2, completed: 1 },
        { requirementId: 'full', total: 3, completed: 3 },
      ]);
    });

    const ids = async (query: object) =>
      (await service.findByProject(PROJECT, query)).map((r) => r.id);

    it('returns everything without filters', async () => {
      expect(await ids({})).toEqual(['none', 'half', 'full']);
    });

    it('filters by range and excludes requirements without tasks', async () => {
      expect(await ids({ minProgress: 0 })).toEqual(['half', 'full']);
      expect(await ids({ minProgress: 60 })).toEqual(['full']);
      expect(await ids({ maxProgress: 50 })).toEqual(['half']);
      expect(await ids({ minProgress: 50, maxProgress: 50 })).toEqual(['half']);
    });

    it('filters by having tasks', async () => {
      expect(await ids({ hasTasks: false })).toEqual(['none']);
      expect(await ids({ hasTasks: true })).toEqual(['half', 'full']);
    });

    it('escapes LIKE wildcards in search', async () => {
      const qb = mockQueryBuilder({ rows: [] });
      await service.findByProject(PROJECT, { search: '50%_x' });
      expect(qb.andWhere).toHaveBeenCalledWith(expect.any(String), {
        search: '%50\\%\\_x%',
      });
    });
  });

  // ── summary ──

  describe('getProjectSummary', () => {
    it('counts done by hand, excludes discarded from the total', async () => {
      requirementRepository.find.mockResolvedValue([
        {
          id: 'a',
          type: RequirementType.FUNCTIONAL,
          status: RequirementStatus.DONE,
        },
        {
          id: 'b',
          type: RequirementType.FUNCTIONAL,
          status: RequirementStatus.ACTIVE,
        },
        {
          id: 'c',
          type: RequirementType.NON_FUNCTIONAL,
          status: RequirementStatus.DRAFT,
        },
        {
          id: 'd',
          type: RequirementType.NON_FUNCTIONAL,
          status: RequirementStatus.DISCARDED,
        },
      ]);
      dataSource.query.mockResolvedValue([
        { requirementId: 'a', total: 2, completed: 2 },
        { requirementId: 'b', total: 2, completed: 2 },
        { requirementId: 'd', total: 1, completed: 1 },
      ]);

      const summary = await service.getProjectSummary(PROJECT);

      expect(summary).toEqual({
        projectId: PROJECT,
        total: 3,
        done: 1,
        percentDone: 33,
        discarded: 1,
        byStatus: { draft: 1, active: 1, done: 1, discarded: 1 },
        byType: {
          functional: { total: 2, done: 1 },
          non_functional: { total: 1, done: 0 },
        },
        withoutTasks: 1,
        fullyProgressed: 2,
      });
    });

    it('has a null percentage for a project without requirements', async () => {
      requirementRepository.find.mockResolvedValue([]);
      const summary = await service.getProjectSummary(PROJECT);
      expect(summary.total).toBe(0);
      expect(summary.percentDone).toBeNull();
    });
  });

  // ── import ──

  describe('importMarkdown', () => {
    it('rejects a document without requirements', async () => {
      await expect(
        service.importMarkdown(
          PROJECT,
          { markdown: '# Nada aqui' },
          makeUser(),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('creates new codes and reports skipped ones by line', async () => {
      requirementRepository.find.mockResolvedValue([{ code: 'RF-02' }]);
      manager.save.mockImplementation((_e: unknown, list: Requirement[]) =>
        Promise.resolve(list.map((r, i) => ({ ...r, id: `new-${i}` }))),
      );
      mockQueryBuilder({ max: 4 });

      const result = await service.importMarkdown(
        PROJECT,
        {
          markdown: [
            '- RF-01 Uno',
            '- RF-02 Ya existe',
            '- RF-01 Repetido',
            '- RNF-01',
            '- RNF-02 Rendimiento',
          ].join('\n'),
          status: RequirementStatus.ACTIVE,
        },
        makeUser(),
      );

      expect(result.totalFound).toBe(5);
      expect(result.created).toEqual([
        {
          id: 'new-0',
          code: 'RF-01',
          type: RequirementType.FUNCTIONAL,
          title: 'Uno',
        },
        {
          id: 'new-1',
          code: 'RNF-02',
          type: RequirementType.NON_FUNCTIONAL,
          title: 'Rendimiento',
        },
      ]);
      expect(result.skipped).toEqual([
        { code: 'RF-02', line: 2, reason: 'already_exists' },
        { code: 'RF-01', line: 3, reason: 'duplicate_in_document' },
        { code: 'RNF-01', line: 4, reason: 'missing_title' },
      ]);
      const saved = (manager.save.mock.calls[0] as [unknown, Requirement[]])[1];
      expect(saved.map((r) => [r.position, r.status])).toEqual([
        [5, RequirementStatus.ACTIVE],
        [6, RequirementStatus.ACTIVE],
      ]);
    });

    it('maps a concurrent duplicate to 409', async () => {
      requirementRepository.find.mockResolvedValue([]);
      manager.save.mockRejectedValue(uniqueViolation());
      await expect(
        service.importMarkdown(
          PROJECT,
          { markdown: '- RF-01 Uno' },
          makeUser(),
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('creates nothing when every code exists', async () => {
      requirementRepository.find.mockResolvedValue([{ code: 'RF-01' }]);
      const result = await service.importMarkdown(
        PROJECT,
        { markdown: '- RF-01 Uno' },
        makeUser(),
      );
      expect(result.created).toEqual([]);
      expect(manager.save).not.toHaveBeenCalled();
      expect(activityService.log).not.toHaveBeenCalled();
    });
  });
});
