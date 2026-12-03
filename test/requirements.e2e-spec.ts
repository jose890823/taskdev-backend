/**
 * Requirements, task <-> requirement links, notes and progress — E2E suite.
 *
 * Runs the real app against the e2e database. Covers every rule of
 * docs/requisitos-por-proyecto.md step 1: free linking (any status),
 * progress (direct links only, deleted tasks excluded, "sin tareas"),
 * notes (many, any size, author-only edits), access by project role and
 * API key scopes, link cleanup on deletion and activity events.
 */
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  AuthenticatedUser,
  authDelete,
  authGet,
  authPatch,
  authPost,
  cleanupTestData,
  closeE2EApp,
  createE2EApp,
  createTestUser,
  getDataSource,
  getServer,
  loginAsSuperAdmin,
} from './helpers/e2e-setup';

process.env.MCP_API_KEY_PEPPER_V1 = 'e2e-only-api-key-pepper';
process.env.TASKHUB_MCP_API_KEY_MANAGEMENT_ENABLED = 'true';
process.env.TASKHUB_MCP_API_KEY_AUTHENTICATION_ENABLED = 'true';
process.env.TASKHUB_MCP_API_KEY_EMERGENCY_DISABLE = 'false';

interface Status {
  id: string;
  name: string;
  isDefault: boolean;
  isCompleted: boolean;
}

interface Progress {
  totalTasks: number;
  completedTasks: number;
  percent: number | null;
  hasTasks: boolean;
  isFullyCompleted: boolean;
}

const MISSING_UUID = '9b2f8f0e-1c1e-4c1a-9a51-0d3b7a0c0e99';

describe('Requirements (e2e)', () => {
  let app: INestApplication;
  let owner: AuthenticatedUser;
  let member: AuthenticatedUser;
  let viewer: AuthenticatedUser;
  let outsider: AuthenticatedUser;
  let superAdmin: AuthenticatedUser;
  let projectId: string;
  let otherProjectId: string;
  let moduleId: string;
  let otherModuleId: string;
  let statuses: Status[];
  let doneStatus: Status;
  let todoStatus: Status;

  const token = (u: AuthenticatedUser) => u.tokens.accessToken;
  const db = () => getDataSource();

  async function createTask(
    title: string,
    project: string | null = projectId,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const res = await authPost(app, '/api/tasks', token(owner))
      .send({ title, ...(project ? { projectId: project } : {}), ...extra })
      .expect(201);
    return res.body.data.id as string;
  }

  function createRequirement(
    body: Record<string, unknown>,
    as: AuthenticatedUser = owner,
    project = projectId,
  ) {
    return authPost(
      app,
      `/api/projects/${project}/requirements`,
      token(as),
    ).send(body);
  }

  async function progressOf(requirementId: string): Promise<Progress> {
    const res = await authGet(
      app,
      `/api/requirements/${requirementId}`,
      token(owner),
    ).expect(200);
    return res.body.data.progress as Progress;
  }

  async function setTaskStatus(taskId: string, statusId: string) {
    await authPatch(app, `/api/tasks/${taskId}`, token(owner))
      .send({ statusId })
      .expect(200);
  }

  async function linkCount(where: string, params: string[]): Promise<number> {
    const rows: { count: number }[] = await db().query(
      `SELECT COUNT(*)::int AS count FROM task_requirements WHERE ${where}`,
      params,
    );
    return rows[0].count;
  }

  beforeAll(async () => {
    app = await createE2EApp();
    owner = await createTestUser(app);
    member = await createTestUser(app);
    viewer = await createTestUser(app);
    outsider = await createTestUser(app);
    superAdmin = await loginAsSuperAdmin(app);

    projectId = (
      await authPost(app, '/api/projects', token(owner))
        .send({ name: 'E2E Requirements Project' })
        .expect(201)
    ).body.data.id;
    otherProjectId = (
      await authPost(app, '/api/projects', token(owner))
        .send({ name: 'E2E Requirements Other Project' })
        .expect(201)
    ).body.data.id;

    for (const [user, role] of [
      [member, 'member'],
      [viewer, 'viewer'],
    ] as const) {
      await authPost(app, `/api/projects/${projectId}/members`, token(owner))
        .send({ userId: user.user.id, role })
        .expect(201);
    }

    statuses = (
      await authGet(
        app,
        `/api/projects/${projectId}/statuses`,
        token(owner),
      ).expect(200)
    ).body.data;
    doneStatus = statuses.find((s) => s.isCompleted)!;
    todoStatus = statuses.find((s) => s.isDefault)!;

    moduleId = (
      await authPost(app, `/api/projects/${projectId}/modules`, token(owner))
        .send({ name: 'Fiscal' })
        .expect(201)
    ).body.data.id;
    otherModuleId = (
      await authPost(
        app,
        `/api/projects/${otherProjectId}/modules`,
        token(owner),
      )
        .send({ name: 'Otro' })
        .expect(201)
    ).body.data.id;
  }, 90000);

  afterAll(async () => {
    if (app) {
      await db().query('DELETE FROM mcp_api_keys');
      await cleanupTestData();
      await closeE2EApp();
    }
  });

  // ─── CRUD ────────────────────────────────────────────────────────

  describe('CRUD', () => {
    it('creates with a normalized explicit code and "sin tareas" progress', async () => {
      const res = await createRequirement({
        code: ' rf-10 ',
        type: 'functional',
        title: '  Emitir facturas  ',
        acceptanceCriteria: '- XML valido',
      }).expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({
        projectId,
        code: 'RF-10',
        type: 'functional',
        title: 'Emitir facturas',
        acceptanceCriteria: '- XML valido',
        status: 'draft',
        priority: 'medium',
        moduleId: null,
        progress: {
          totalTasks: 0,
          completedTasks: 0,
          percent: null,
          hasTasks: false,
          isFullyCompleted: false,
        },
      });
    });

    it('generates sequential codes per type when none is given', async () => {
      const rf = await createRequirement({
        type: 'functional',
        title: 'Auto RF',
      }).expect(201);
      const rnf = await createRequirement({
        type: 'non_functional',
        title: 'Auto RNF',
      }).expect(201);
      const rnf2 = await createRequirement({
        type: 'non_functional',
        title: 'Auto RNF 2',
      }).expect(201);

      expect(rf.body.data.code).toBe('RF-11');
      expect(rnf.body.data.code).toBe('RNF-01');
      expect(rnf2.body.data.code).toBe('RNF-02');
    });

    it('rejects a duplicated code with 409', async () => {
      const res = await createRequirement({
        code: 'RF-10',
        type: 'functional',
        title: 'Otra',
      }).expect(409);
      expect(res.body.error.message).toBe(
        'Ya existe un requisito con el codigo RF-10 en este proyecto',
      );
    });

    it('allows the same code in a different project', async () => {
      await createRequirement(
        { code: 'RF-10', type: 'functional', title: 'Otro proyecto' },
        owner,
        otherProjectId,
      ).expect(201);
    });

    it.each([
      [{ code: 'RF 10', type: 'functional', title: 'x' }, 'formato'],
      [{ type: 'functional' }, 'titulo'],
      [{ type: 'functional', title: '   ' }, 'vacio'],
      [{ type: 'otro', title: 'x' }, 'tipo'],
      [{ type: 'functional', title: 'x', status: 'closed' }, 'estado'],
      [{ type: 'functional', title: 'x', position: -1 }, 'posicion'],
      [{ type: 'functional', title: 'x', unknownField: 1 }, 'unknownField'],
    ])('validates the body %p', async (body, fragment) => {
      const res = await createRequirement(body).expect(400);
      expect(JSON.stringify(res.body.error)).toMatch(new RegExp(fragment, 'i'));
    });

    it('accepts a module of the same project and rejects one from another', async () => {
      const ok = await createRequirement({
        type: 'functional',
        title: 'Con modulo',
        moduleId,
      }).expect(201);
      expect(ok.body.data.moduleId).toBe(moduleId);

      const bad = await createRequirement({
        type: 'functional',
        title: 'Modulo ajeno',
        moduleId: otherModuleId,
      }).expect(400);
      expect(bad.body.error.message).toBe(
        'El modulo no existe en este proyecto',
      );
    });

    it('lets members create but not viewers or outsiders', async () => {
      await createRequirement(
        { type: 'functional', title: 'Por member' },
        member,
      ).expect(201);
      await createRequirement(
        { type: 'functional', title: 'Por viewer' },
        viewer,
      ).expect(403);
      await createRequirement(
        { type: 'functional', title: 'Por outsider' },
        outsider,
      ).expect(403);
    });

    it('returns 404 for a missing project (super admin) and 400 for a bad id', async () => {
      await createRequirement(
        { type: 'functional', title: 'x' },
        superAdmin,
        MISSING_UUID,
      ).expect(404);
      await authGet(
        app,
        '/api/projects/not-a-uuid/requirements',
        token(owner),
      ).expect(400);
    });

    it('lets members and viewers read, not outsiders', async () => {
      for (const user of [owner, member, viewer]) {
        const res = await authGet(
          app,
          `/api/projects/${projectId}/requirements`,
          token(user),
        ).expect(200);
        expect(res.body.data.length).toBeGreaterThan(0);
      }
      await authGet(
        app,
        `/api/projects/${projectId}/requirements`,
        token(outsider),
      ).expect(403);
    });

    it('returns the detail, 404 for missing and 403 for outsiders', async () => {
      const created = await createRequirement({
        type: 'functional',
        title: 'Detalle',
      }).expect(201);
      const id = created.body.data.id as string;

      const res = await authGet(
        app,
        `/api/requirements/${id}`,
        token(viewer),
      ).expect(200);
      expect(res.body.data).toMatchObject({ id, tasks: [], notesCount: 0 });

      await authGet(
        app,
        `/api/requirements/${MISSING_UUID}`,
        token(owner),
      ).expect(404);
      await authGet(app, `/api/requirements/${id}`, token(outsider)).expect(
        403,
      );
      await authGet(app, '/api/requirements/xyz', token(owner)).expect(400);
    });

    it('updates fields, clears nullable ones and marks done by hand', async () => {
      const created = await createRequirement({
        type: 'functional',
        title: 'Editable',
        description: 'antes',
        moduleId,
      }).expect(201);
      const id = created.body.data.id as string;

      const res = await authPatch(app, `/api/requirements/${id}`, token(member))
        .send({
          title: 'Editado',
          description: null,
          moduleId: null,
          priority: 'high',
          status: 'done',
          type: 'non_functional',
        })
        .expect(200);

      expect(res.body.data).toMatchObject({
        title: 'Editado',
        description: null,
        moduleId: null,
        priority: 'high',
        status: 'done',
        type: 'non_functional',
        progress: { hasTasks: false, percent: null },
      });
    });

    it('rejects nulls on required fields, viewers and duplicate codes', async () => {
      const created = await createRequirement({
        type: 'functional',
        title: 'Reglas',
      }).expect(201);
      const id = created.body.data.id as string;

      await authPatch(app, `/api/requirements/${id}`, token(owner))
        .send({ title: null })
        .expect(400);
      await authPatch(app, `/api/requirements/${id}`, token(owner))
        .send({ status: null })
        .expect(400);
      await authPatch(app, `/api/requirements/${id}`, token(viewer))
        .send({ title: 'x' })
        .expect(403);
      const dup = await authPatch(app, `/api/requirements/${id}`, token(owner))
        .send({ code: 'rf-10' })
        .expect(409);
      expect(dup.body.error.message).toContain('RF-10');
    });

    it('deletes only as owner/admin; codes stay unique only among live ones', async () => {
      const created = await createRequirement({
        code: 'RF-50',
        type: 'functional',
        title: 'Borrable',
      }).expect(201);
      const id = created.body.data.id as string;

      await authDelete(app, `/api/requirements/${id}`, token(member)).expect(
        403,
      );
      await authDelete(app, `/api/requirements/${id}`, token(owner)).expect(
        200,
      );
      await authGet(app, `/api/requirements/${id}`, token(owner)).expect(404);
      await authDelete(app, `/api/requirements/${id}`, token(owner)).expect(
        404,
      );

      // an explicit code can be reused after deletion...
      await createRequirement({
        code: 'RF-50',
        type: 'functional',
        title: 'Reusa codigo',
      }).expect(201);
      // ...but generated codes never go back to a deleted number
      const next = await createRequirement({
        type: 'functional',
        title: 'Siguiente',
      }).expect(201);
      expect(next.body.data.code).toBe('RF-51');
    });
  });

  // ─── Free links and progress ─────────────────────────────────────

  describe('links and progress', () => {
    let reqA: string;
    let t1: string;
    let t2: string;
    let t3: string;

    beforeAll(async () => {
      reqA = (
        await createRequirement({
          type: 'functional',
          title: 'Vinculos',
        }).expect(201)
      ).body.data.id;
      t1 = await createTask('Tarea 1');
      t2 = await createTask('Tarea 2');
      t3 = await createTask('Tarea 3');
    });

    it('links tasks and starts at 0 % (not "sin tareas")', async () => {
      const res = await authPost(
        app,
        `/api/requirements/${reqA}/tasks`,
        token(member),
      )
        .send({ taskIds: [t1, t2] })
        .expect(200);

      expect(res.body.data).toEqual({
        requirementId: reqA,
        linkedTaskIds: [t1, t2],
        alreadyLinkedTaskIds: [],
        progress: {
          totalTasks: 2,
          completedTasks: 0,
          percent: 0,
          hasTasks: true,
          isFullyCompleted: false,
        },
      });
    });

    it('linking again is a no-op, never a duplicate or an error', async () => {
      const res = await authPost(
        app,
        `/api/requirements/${reqA}/tasks`,
        token(owner),
      )
        .send({ taskIds: [t1] })
        .expect(200);

      expect(res.body.data.linkedTaskIds).toEqual([]);
      expect(res.body.data.alreadyLinkedTaskIds).toEqual([t1]);
      expect(await linkCount('"requirementId" = $1', [reqA])).toBe(2);
    });

    it('recalculates progress when a linked task is completed or reopened', async () => {
      await setTaskStatus(t1, doneStatus.id);
      expect(await progressOf(reqA)).toMatchObject({
        totalTasks: 2,
        completedTasks: 1,
        percent: 50,
      });

      await setTaskStatus(t2, doneStatus.id);
      expect(await progressOf(reqA)).toMatchObject({
        percent: 100,
        isFullyCompleted: true,
      });

      await setTaskStatus(t2, todoStatus.id);
      expect(await progressOf(reqA)).toMatchObject({
        percent: 50,
        isFullyCompleted: false,
      });
    });

    it('does not mark the requirement done automatically at 100 %', async () => {
      const solo = (
        await createRequirement({ type: 'functional', title: 'Al 100' }).expect(
          201,
        )
      ).body.data.id as string;
      await authPost(app, `/api/requirements/${solo}/tasks`, token(owner))
        .send({ taskIds: [t1] })
        .expect(200);

      const res = await authGet(
        app,
        `/api/requirements/${solo}`,
        token(owner),
      ).expect(200);
      expect(res.body.data.progress.percent).toBe(100);
      expect(res.body.data.status).toBe('draft');
    });

    it('links regardless of requirement status (done, discarded) or task status', async () => {
      for (const status of ['done', 'discarded', 'active']) {
        const id = (
          await createRequirement({
            type: 'non_functional',
            title: `Estado ${status}`,
            status,
          }).expect(201)
        ).body.data.id as string;

        // t1 is completed, t3 is open
        const res = await authPost(
          app,
          `/api/requirements/${id}/tasks`,
          token(member),
        )
          .send({ taskIds: [t1, t3] })
          .expect(200);
        expect(res.body.data.linkedTaskIds).toEqual([t1, t3]);

        const unlink = await authDelete(
          app,
          `/api/requirements/${id}/tasks/${t1}`,
          token(member),
        ).expect(200);
        expect(unlink.body.data.unlinked).toBe(true);
      }
    });

    it('counts only directly linked tasks, not their subtasks', async () => {
      const parent = await createTask('Padre');
      const sub = (
        await authPost(app, `/api/tasks/${parent}/subtasks`, token(owner))
          .send({ title: 'Hija' })
          .expect(201)
      ).body.data.id as string;
      const req = (
        await createRequirement({
          type: 'functional',
          title: 'Subtareas',
        }).expect(201)
      ).body.data.id as string;

      await authPost(app, `/api/requirements/${req}/tasks`, token(owner))
        .send({ taskIds: [parent] })
        .expect(200);
      await setTaskStatus(sub, doneStatus.id);
      expect(await progressOf(req)).toMatchObject({
        totalTasks: 1,
        completedTasks: 0,
        percent: 0,
      });

      // a subtask linked directly counts on its own
      await authPost(app, `/api/requirements/${req}/tasks`, token(owner))
        .send({ taskIds: [sub] })
        .expect(200);
      expect(await progressOf(req)).toMatchObject({
        totalTasks: 2,
        completedTasks: 1,
        percent: 50,
      });
    });

    it('rejects tasks from another project, personal tasks and missing tasks', async () => {
      const foreign = await createTask('Ajena', otherProjectId);
      const personal = await createTask('Personal', null);

      const cross = await authPost(
        app,
        `/api/requirements/${reqA}/tasks`,
        token(owner),
      )
        .send({ taskIds: [foreign] })
        .expect(400);
      expect(cross.body.error.message).toBe(
        'Solo se pueden vincular tareas del mismo proyecto que el requisito',
      );
      await authPost(app, `/api/requirements/${reqA}/tasks`, token(owner))
        .send({ taskIds: [personal] })
        .expect(400);
      const missing = await authPost(
        app,
        `/api/requirements/${reqA}/tasks`,
        token(owner),
      )
        .send({ taskIds: [MISSING_UUID] })
        .expect(404);
      expect(missing.body.error.message).toContain(MISSING_UUID);

      // nothing was linked by the failed calls
      expect(await linkCount('"requirementId" = $1', [reqA])).toBe(2);
    });

    it('validates the link body', async () => {
      for (const body of [
        {},
        { taskIds: [] },
        { taskIds: ['x'] },
        { taskIds: [t1, t1] },
      ]) {
        await authPost(app, `/api/requirements/${reqA}/tasks`, token(owner))
          .send(body)
          .expect(400);
      }
    });

    it('viewers and outsiders cannot link or unlink', async () => {
      await authPost(app, `/api/requirements/${reqA}/tasks`, token(viewer))
        .send({ taskIds: [t3] })
        .expect(403);
      await authDelete(
        app,
        `/api/requirements/${reqA}/tasks/${t1}`,
        token(viewer),
      ).expect(403);
      await authPost(app, `/api/requirements/${reqA}/tasks`, token(outsider))
        .send({ taskIds: [t3] })
        .expect(403);
    });

    it('unlinks freely and idempotently', async () => {
      const first = await authDelete(
        app,
        `/api/requirements/${reqA}/tasks/${t2}`,
        token(member),
      ).expect(200);
      expect(first.body.data).toMatchObject({
        unlinked: true,
        progress: { totalTasks: 1, completedTasks: 1, percent: 100 },
      });

      const again = await authDelete(
        app,
        `/api/requirements/${reqA}/tasks/${t2}`,
        token(member),
      ).expect(200);
      expect(again.body.data.unlinked).toBe(false);

      // a never-linked or unknown task is not an error either
      await authDelete(
        app,
        `/api/requirements/${reqA}/tasks/${MISSING_UUID}`,
        token(member),
      ).expect(200);
    });

    it('shows linked tasks with their status in the detail', async () => {
      const res = await authGet(
        app,
        `/api/requirements/${reqA}`,
        token(owner),
      ).expect(200);
      expect(res.body.data.tasks).toEqual([
        expect.objectContaining({
          id: t1,
          title: 'Tarea 1',
          status: expect.objectContaining({
            id: doneStatus.id,
            isCompleted: true,
          }),
        }),
      ]);
    });

    describe('from the task side', () => {
      let reqB: string;
      let reqC: string;

      beforeAll(async () => {
        reqB = (
          await createRequirement({
            type: 'functional',
            title: 'Lado tarea B',
          }).expect(201)
        ).body.data.id;
        reqC = (
          await createRequirement({
            type: 'non_functional',
            title: 'Lado tarea C',
          }).expect(201)
        ).body.data.id;
      });

      it('links a task to several requirements at once (many-to-many)', async () => {
        const res = await authPost(
          app,
          `/api/tasks/${t3}/requirements`,
          token(member),
        )
          .send({ requirementIds: [reqB, reqC] })
          .expect(200);
        expect(res.body.data).toEqual({
          taskId: t3,
          linkedRequirementIds: [reqB, reqC],
          alreadyLinkedRequirementIds: [],
        });
      });

      it('lists the requirements of a task with progress', async () => {
        const res = await authGet(
          app,
          `/api/tasks/${t3}/requirements`,
          token(viewer),
        ).expect(200);
        const ids = (res.body.data as { id: string }[]).map((r) => r.id);
        expect(ids).toEqual(expect.arrayContaining([reqB, reqC]));
        expect(res.body.data[0].progress.hasTasks).toBe(true);
      });

      it('rejects requirements of another project', async () => {
        const foreignReq = (
          await createRequirement(
            { type: 'functional', title: 'Ajeno' },
            owner,
            otherProjectId,
          ).expect(201)
        ).body.data.id as string;
        await authPost(app, `/api/tasks/${t3}/requirements`, token(owner))
          .send({ requirementIds: [foreignReq] })
          .expect(400);
      });

      it('rejects personal tasks', async () => {
        const personal = await createTask('Personal 2', null);
        const res = await authPost(
          app,
          `/api/tasks/${personal}/requirements`,
          token(owner),
        )
          .send({ requirementIds: [reqB] })
          .expect(400);
        expect(res.body.error.message).toBe(
          'Solo las tareas de un proyecto pueden vincularse a requisitos',
        );
      });

      it('unlinks idempotently from the task side', async () => {
        const first = await authDelete(
          app,
          `/api/tasks/${t3}/requirements/${reqC}`,
          token(member),
        ).expect(200);
        expect(first.body.data.unlinked).toBe(true);
        const again = await authDelete(
          app,
          `/api/tasks/${t3}/requirements/${reqC}`,
          token(member),
        ).expect(200);
        expect(again.body.data.unlinked).toBe(false);
      });

      it('outsiders cannot see a task requirements', async () => {
        await authGet(
          app,
          `/api/tasks/${t3}/requirements`,
          token(outsider),
        ).expect(403);
      });
    });
  });

  // ─── Cleanup on deletion ─────────────────────────────────────────

  describe('link cleanup', () => {
    it('deleting a task removes its links and those of its subtasks', async () => {
      const parent = await createTask('Padre a borrar');
      const sub = (
        await authPost(app, `/api/tasks/${parent}/subtasks`, token(owner))
          .send({ title: 'Hija a borrar' })
          .expect(201)
      ).body.data.id as string;
      const keep = await createTask('Se queda');
      const req = (
        await createRequirement({
          type: 'functional',
          title: 'Limpieza',
        }).expect(201)
      ).body.data.id as string;
      await authPost(app, `/api/requirements/${req}/tasks`, token(owner))
        .send({ taskIds: [parent, sub, keep] })
        .expect(200);
      await setTaskStatus(keep, doneStatus.id);

      await authDelete(app, `/api/tasks/${parent}`, token(owner)).expect(200);

      expect(
        await linkCount('"taskId" = ANY($1)', [`{${parent},${sub}}`]),
      ).toBe(0);
      expect(await progressOf(req)).toMatchObject({
        totalTasks: 1,
        completedTasks: 1,
        percent: 100,
      });
    });

    it('a soft-deleted task never counts even if a link row survived', async () => {
      const task = await createTask('Fantasma');
      const req = (
        await createRequirement({
          type: 'functional',
          title: 'Fantasma',
        }).expect(201)
      ).body.data.id as string;
      await authPost(app, `/api/requirements/${req}/tasks`, token(owner))
        .send({ taskIds: [task] })
        .expect(200);
      // simulate a deletion made outside the API
      await db().query(`UPDATE tasks SET "deletedAt" = now() WHERE id = $1`, [
        task,
      ]);

      expect(await progressOf(req)).toMatchObject({
        hasTasks: false,
        percent: null,
      });
      const detail = await authGet(
        app,
        `/api/requirements/${req}`,
        token(owner),
      ).expect(200);
      expect(detail.body.data.tasks).toEqual([]);
      // and it cannot be linked again
      await authPost(app, `/api/requirements/${req}/tasks`, token(owner))
        .send({ taskIds: [task] })
        .expect(404);
    });

    it('deleting a requirement removes its links and hides it from tasks', async () => {
      const task = await createTask('Con requisito borrado');
      const req = (
        await createRequirement({
          type: 'functional',
          title: 'A borrar',
        }).expect(201)
      ).body.data.id as string;
      await authPost(app, `/api/requirements/${req}/tasks`, token(owner))
        .send({ taskIds: [task] })
        .expect(200);

      await authDelete(app, `/api/requirements/${req}`, token(owner)).expect(
        200,
      );

      expect(await linkCount('"requirementId" = $1', [req])).toBe(0);
      const res = await authGet(
        app,
        `/api/tasks/${task}/requirements`,
        token(owner),
      ).expect(200);
      expect(res.body.data).toEqual([]);
    });
  });

  // ─── Listing, filters, summary, reorder ──────────────────────────

  describe('listing', () => {
    let project: string;
    let ids: Record<string, string>;

    beforeAll(async () => {
      project = (
        await authPost(app, '/api/projects', token(owner))
          .send({ name: 'E2E Requirements Listing' })
          .expect(201)
      ).body.data.id;
      await authPost(app, `/api/projects/${project}/members`, token(owner))
        .send({ userId: viewer.user.id, role: 'viewer' })
        .expect(201);
      const projectStatuses: Status[] = (
        await authGet(
          app,
          `/api/projects/${project}/statuses`,
          token(owner),
        ).expect(200)
      ).body.data;
      const done = projectStatuses.find((s) => s.isCompleted)!;
      const mod = (
        await authPost(app, `/api/projects/${project}/modules`, token(owner))
          .send({ name: 'Pagos' })
          .expect(201)
      ).body.data.id as string;

      const make = async (body: Record<string, unknown>) =>
        (await createRequirement(body, owner, project).expect(201)).body.data
          .id as string;
      ids = {
        empty: await make({
          code: 'RF-01',
          type: 'functional',
          title: 'Vacio',
        }),
        half: await make({
          code: 'RF-02',
          type: 'functional',
          title: 'Factura a medias',
          moduleId: mod,
          status: 'active',
        }),
        full: await make({
          code: 'RNF-01',
          type: 'non_functional',
          title: 'Rendimiento 100%_ok',
          status: 'done',
        }),
        discarded: await make({
          code: 'RNF-02',
          type: 'non_functional',
          title: 'Descartado',
          status: 'discarded',
        }),
      };
      const a = await createTask('L1', project, { statusId: done.id });
      const b = await createTask('L2', project);
      await authPost(app, `/api/requirements/${ids.half}/tasks`, token(owner))
        .send({ taskIds: [a, b] })
        .expect(200);
      await authPost(app, `/api/requirements/${ids.full}/tasks`, token(owner))
        .send({ taskIds: [a] })
        .expect(200);
    });

    const list = async (query = '') =>
      (
        await authGet(
          app,
          `/api/projects/${project}/requirements${query}`,
          token(owner),
        ).expect(200)
      ).body.data as { id: string; code: string }[];
    const codes = async (query = '') => (await list(query)).map((r) => r.code);

    it('orders RF before RNF, then by position', async () => {
      expect(await codes()).toEqual(['RF-01', 'RF-02', 'RNF-01', 'RNF-02']);
    });

    it.each([
      ['?type=non_functional', ['RNF-01', 'RNF-02']],
      ['?status=active', ['RF-02']],
      ['?moduleId=none', ['RF-01', 'RNF-01', 'RNF-02']],
      ['?search=factura', ['RF-02']],
      ['?search=100%25_', ['RNF-01']],
      ['?search=rnf-0', ['RNF-01', 'RNF-02']],
      ['?hasTasks=false', ['RF-01', 'RNF-02']],
      ['?hasTasks=true', ['RF-02', 'RNF-01']],
      ['?minProgress=0', ['RF-02', 'RNF-01']],
      ['?minProgress=51', ['RNF-01']],
      ['?maxProgress=50', ['RF-02']],
      ['?minProgress=50&maxProgress=50', ['RF-02']],
    ])('filters %s', async (query, expected) => {
      expect(await codes(query)).toEqual(expected);
    });

    it('filters by module id', async () => {
      const all = await list();
      const withModule = await authGet(
        app,
        `/api/projects/${project}/requirements?moduleId=${
          (
            await authGet(
              app,
              `/api/requirements/${ids.half}`,
              token(owner),
            ).expect(200)
          ).body.data.moduleId
        }`,
        token(owner),
      ).expect(200);
      expect(all).toHaveLength(4);
      expect(withModule.body.data.map((r: { code: string }) => r.code)).toEqual(
        ['RF-02'],
      );
    });

    it.each([
      '?minProgress=101',
      '?minProgress=-1',
      '?minProgress=abc',
      '?hasTasks=maybe',
      '?type=x',
      '?moduleId=abc',
      '?other=1',
    ])('rejects invalid query %s', async (query) => {
      await authGet(
        app,
        `/api/projects/${project}/requirements${query}`,
        token(owner),
      ).expect(400);
    });

    it('summarizes "X de Y requisitos completos" without discarded ones', async () => {
      const res = await authGet(
        app,
        `/api/projects/${project}/requirements/summary`,
        token(viewer),
      ).expect(200);
      expect(res.body.data).toEqual({
        projectId: project,
        total: 3,
        done: 1,
        percentDone: 33,
        discarded: 1,
        byStatus: { draft: 1, active: 1, done: 1, discarded: 1 },
        byType: {
          functional: { total: 2, done: 0 },
          non_functional: { total: 1, done: 1 },
        },
        withoutTasks: 1,
        fullyProgressed: 1,
      });
    });

    it('summary is forbidden to outsiders', async () => {
      await authGet(
        app,
        `/api/projects/${project}/requirements/summary`,
        token(outsider),
      ).expect(403);
    });

    it('reorders within a type', async () => {
      await authPatch(
        app,
        `/api/projects/${project}/requirements/reorder`,
        token(owner),
      )
        .send({ ids: [ids.half, ids.empty] })
        .expect(200);
      expect(await codes('?type=functional')).toEqual(['RF-02', 'RF-01']);
    });

    it('rejects reordering with ids of another project', async () => {
      const foreign = (
        await createRequirement({
          type: 'functional',
          title: 'Ajeno orden',
        }).expect(201)
      ).body.data.id as string;
      await authPatch(
        app,
        `/api/projects/${project}/requirements/reorder`,
        token(owner),
      )
        .send({ ids: [ids.half, foreign] })
        .expect(400);
      await authPatch(
        app,
        `/api/projects/${project}/requirements/reorder`,
        token(owner),
      )
        .send({ ids: [] })
        .expect(400);
    });
  });

  // ─── Markdown import ─────────────────────────────────────────────

  describe('import', () => {
    let project: string;

    beforeAll(async () => {
      project = (
        await authPost(app, '/api/projects', token(owner))
          .send({ name: 'E2E Requirements Import' })
          .expect(201)
      ).body.data.id;
      await authPost(app, `/api/projects/${project}/members`, token(owner))
        .send({ userId: member.user.id, role: 'member' })
        .expect(201);
      await createRequirement(
        { code: 'RF-02', type: 'functional', title: 'Ya existia' },
        owner,
        project,
      ).expect(201);
    });

    it('creates requirements from Markdown and reports what it skipped', async () => {
      const markdown = [
        '# Requisitos',
        '',
        '- **RF-01** Crear usuarios',
        '- **RF-02** Ya existe en el proyecto',
        '| RNF-01 | Responder en menos de 2 s | Alta |',
        '- RF-01 Repetido en el documento',
        '- **RNF-02**',
        'Texto normal que menciona RF-99 no cuenta.',
      ].join('\n');

      const res = await authPost(
        app,
        `/api/projects/${project}/requirements/import`,
        token(member),
      )
        .send({ markdown, status: 'active' })
        .expect(201);

      expect(res.body.data.totalFound).toBe(5);
      expect(
        res.body.data.created.map((r: { code: string; title: string }) => [
          r.code,
          r.title,
        ]),
      ).toEqual([
        ['RF-01', 'Crear usuarios'],
        ['RNF-01', 'Responder en menos de 2 s'],
      ]);
      expect(res.body.data.skipped).toEqual([
        { code: 'RF-02', line: 4, reason: 'already_exists' },
        { code: 'RF-01', line: 6, reason: 'duplicate_in_document' },
        { code: 'RNF-02', line: 7, reason: 'missing_title' },
      ]);

      const listed = await authGet(
        app,
        `/api/projects/${project}/requirements`,
        token(owner),
      ).expect(200);
      const imported = listed.body.data.find(
        (r: { code: string }) => r.code === 'RNF-01',
      );
      expect(imported).toMatchObject({
        type: 'non_functional',
        status: 'active',
      });
    });

    it('importing the same document again creates nothing', async () => {
      const res = await authPost(
        app,
        `/api/projects/${project}/requirements/import`,
        token(owner),
      )
        .send({ markdown: '- RF-01 Crear usuarios' })
        .expect(201);
      expect(res.body.data.created).toEqual([]);
    });

    it('rejects documents without requirements and viewers', async () => {
      await authPost(
        app,
        `/api/projects/${project}/requirements/import`,
        token(owner),
      )
        .send({ markdown: '# Solo un titulo' })
        .expect(400);
      await authPost(
        app,
        `/api/projects/${projectId}/requirements/import`,
        token(viewer),
      )
        .send({ markdown: '- RF-77 Algo' })
        .expect(403);
    });
  });

  // ─── Notes ───────────────────────────────────────────────────────

  describe('notes', () => {
    let req: string;
    let task: string;

    beforeAll(async () => {
      req = (
        await createRequirement({
          type: 'functional',
          title: 'Con notas',
        }).expect(201)
      ).body.data.id;
      task = await createTask('Tarea con notas');
    });

    for (const target of ['requirement', 'task'] as const) {
      describe(`on a ${target}`, () => {
        const base = () =>
          target === 'requirement'
            ? `/api/requirements/${req}/notes`
            : `/api/tasks/${task}/notes`;
        let noteId: string;

        it('adds several notes of any size, in creation order', async () => {
          const long = `Linea larga\n${'x'.repeat(90_000)}`;
          const first = await authPost(app, base(), token(member))
            .send({ content: 'Primera nota' })
            .expect(201);
          noteId = first.body.data.id;
          expect(first.body.data).toMatchObject({
            content: 'Primera nota',
            isEdited: false,
            author: { id: member.user.id },
          });
          await authPost(app, base(), token(owner))
            .send({ content: long })
            .expect(201);
          await authPost(app, base(), token(viewer))
            .send({ content: 'El viewer tambien anota' })
            .expect(201);

          const res = await authGet(app, base(), token(viewer)).expect(200);
          expect(
            res.body.data.map((n: { content: string }) => n.content.length),
          ).toEqual(['Primera nota'.length, long.length, 23]);
        });

        it('rejects empty content and outsiders', async () => {
          for (const content of ['', '   \n ']) {
            await authPost(app, base(), token(owner))
              .send({ content })
              .expect(400);
          }
          await authPost(app, base(), token(owner)).send({}).expect(400);
          await authPost(app, base(), token(outsider))
            .send({ content: 'x' })
            .expect(403);
          await authGet(app, base(), token(outsider)).expect(403);
        });

        it('only the author edits; edits are flagged', async () => {
          await authPatch(app, `/api/notes/${noteId}`, token(owner))
            .send({ content: 'Intruso' })
            .expect(403);
          const res = await authPatch(
            app,
            `/api/notes/${noteId}`,
            token(member),
          )
            .send({ content: 'Primera nota editada' })
            .expect(200);
          expect(res.body.data).toMatchObject({
            content: 'Primera nota editada',
            isEdited: true,
          });
          await authPatch(app, `/api/notes/${noteId}`, token(outsider))
            .send({ content: 'x' })
            .expect(403);
        });

        it('a super admin can edit any note', async () => {
          await authPatch(app, `/api/notes/${noteId}`, token(superAdmin))
            .send({ content: 'Corregida por admin' })
            .expect(200);
        });

        it('only the author deletes; deleted notes disappear', async () => {
          await authDelete(app, `/api/notes/${noteId}`, token(owner)).expect(
            403,
          );
          await authDelete(app, `/api/notes/${noteId}`, token(member)).expect(
            200,
          );
          await authPatch(app, `/api/notes/${noteId}`, token(member))
            .send({ content: 'x' })
            .expect(404);
          const res = await authGet(app, base(), token(owner)).expect(200);
          expect(res.body.data.map((n: { id: string }) => n.id)).not.toContain(
            noteId,
          );
        });
      });
    }

    it('notes are not comments', async () => {
      const res = await authGet(
        app,
        `/api/comments/task/${task}`,
        token(owner),
      ).expect(200);
      expect(res.body.data).toEqual([]);
    });

    it('notes of a deleted requirement are no longer reachable', async () => {
      const temp = (
        await createRequirement({
          type: 'functional',
          title: 'Temporal',
        }).expect(201)
      ).body.data.id as string;
      const note = (
        await authPost(app, `/api/requirements/${temp}/notes`, token(owner))
          .send({ content: 'Nota huerfana' })
          .expect(201)
      ).body.data.id as string;

      await authDelete(app, `/api/requirements/${temp}`, token(owner)).expect(
        200,
      );

      await authPatch(app, `/api/notes/${note}`, token(owner))
        .send({ content: 'x' })
        .expect(404);
      await authGet(
        app,
        `/api/requirements/${temp}/notes`,
        token(owner),
      ).expect(404);
    });

    it('the detail reports how many notes a requirement has', async () => {
      const res = await authGet(
        app,
        `/api/requirements/${req}`,
        token(owner),
      ).expect(200);
      expect(res.body.data.notesCount).toBe(2);
    });
  });

  // ─── Activity ────────────────────────────────────────────────────

  describe('activity', () => {
    it('records create, complete, link and unlink events', async () => {
      const task = await createTask('Actividad');
      const req = (
        await createRequirement({
          type: 'functional',
          title: 'Actividad',
        }).expect(201)
      ).body.data.id as string;
      await authPost(app, `/api/requirements/${req}/tasks`, token(owner))
        .send({ taskIds: [task] })
        .expect(200);
      await authDelete(
        app,
        `/api/requirements/${req}/tasks/${task}`,
        token(owner),
      ).expect(200);
      await authPatch(app, `/api/requirements/${req}`, token(owner))
        .send({ status: 'done' })
        .expect(200);

      const rows: { type: string }[] = await db().query(
        `SELECT type FROM activity_logs
          WHERE "projectId" = $1 AND metadata->>'requirementId' = $2
          ORDER BY "createdAt" ASC`,
        [projectId, req],
      );
      expect(rows.map((r) => r.type)).toEqual([
        'requirement_created',
        'requirement_task_linked',
        'requirement_task_unlinked',
        'requirement_completed',
      ]);
    });
  });

  // ─── API keys ────────────────────────────────────────────────────

  describe('API keys', () => {
    let readKey: string;
    let writeKey: string;
    let req: string;
    let otherReq: string;
    let task: string;

    const keyRequest = (
      method: 'get' | 'post' | 'patch' | 'delete',
      path: string,
      key: string,
    ) =>
      request(getServer(app))
        [method](path)
        .set('Authorization', `Bearer ${key}`);

    beforeAll(async () => {
      const create = async (scopes: string[]) =>
        (
          await authPost(app, '/api/api-keys', token(owner))
            .send({
              name: `E2E requirements ${scopes.join(',')}`,
              projectId,
              scopes,
              expirationDays: 30,
            })
            .expect(201)
        ).body.data.secret as string;
      readKey = await create(['requirements:read']);
      writeKey = await create([
        'requirements:read',
        'requirements:write',
        'notes:read',
        'notes:write',
      ]);
      req = (
        await createRequirement({
          type: 'functional',
          title: 'Por API key',
        }).expect(201)
      ).body.data.id;
      otherReq = (
        await createRequirement(
          { type: 'functional', title: 'Otro proyecto API key' },
          owner,
          otherProjectId,
        ).expect(201)
      ).body.data.id;
      task = await createTask('Tarea API key');
    });

    it('reads with requirements:read', async () => {
      await keyRequest(
        'get',
        `/api/projects/${projectId}/requirements`,
        readKey,
      ).expect(200);
      await keyRequest(
        'get',
        `/api/requirements/${req}?projectId=${projectId}`,
        readKey,
      ).expect(200);
    });

    it('cannot write or read notes without the scopes', async () => {
      await keyRequest(
        'post',
        `/api/projects/${projectId}/requirements`,
        readKey,
      )
        .send({ type: 'functional', title: 'x' })
        .expect(403);
      await keyRequest(
        'get',
        `/api/requirements/${req}/notes?projectId=${projectId}`,
        readKey,
      ).expect(403);
    });

    it('is confined to its own project', async () => {
      await keyRequest(
        'get',
        `/api/projects/${otherProjectId}/requirements`,
        readKey,
      ).expect(403);
      await keyRequest(
        'get',
        `/api/requirements/${otherReq}?projectId=${projectId}`,
        readKey,
      ).expect(403);
      // without a projectId the binding cannot be checked
      await keyRequest('get', `/api/requirements/${req}`, readKey).expect(403);
    });

    it('writes, links and annotates with the write scopes', async () => {
      await keyRequest(
        'post',
        `/api/projects/${projectId}/requirements`,
        writeKey,
      )
        .send({ type: 'non_functional', title: 'Creado por MCP' })
        .expect(201);
      const link = await keyRequest(
        'post',
        `/api/requirements/${req}/tasks?projectId=${projectId}`,
        writeKey,
      )
        .send({ taskIds: [task] })
        .expect(200);
      expect(link.body.data.linkedTaskIds).toEqual([task]);
      await keyRequest(
        'post',
        `/api/tasks/${task}/notes?projectId=${projectId}`,
        writeKey,
      )
        .send({ content: 'Nota desde la API key' })
        .expect(201);
      const notes = await keyRequest(
        'get',
        `/api/tasks/${task}/notes?projectId=${projectId}`,
        writeKey,
      ).expect(200);
      expect(notes.body.data).toHaveLength(1);
    });
  });
});
