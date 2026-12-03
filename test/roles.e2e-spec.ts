/**
 * Organization `manager` and project `qa` roles — E2E suite.
 *
 * docs/requisitos-por-proyecto.md §8 and decisions T-06..T-08:
 * - manager sees every project of its organization without joining each one,
 *   creates, assigns and reviews (changes status of) any task there;
 * - qa has the same powers, only in the projects it was added to;
 * - neither deletes tasks or requirements, nor manages statuses or members;
 * - organization owner/admin get no project access from their org role.
 */
import { INestApplication } from '@nestjs/common';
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
} from './helpers/e2e-setup';

interface Status {
  id: string;
  isCompleted: boolean;
  isDefault: boolean;
}

describe('Manager and QA roles (e2e)', () => {
  let app: INestApplication;
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let orgAdmin: AuthenticatedUser;
  let orgMember: AuthenticatedUser;
  let qa: AuthenticatedUser;
  let dev: AuthenticatedUser;
  let orgId: string;
  let projectA: string;
  let projectB: string;
  let personalProject: string;
  let foreignProject: string;
  let doneStatusA: Status;
  let devTask: string;

  const token = (u: AuthenticatedUser) => u.tokens.accessToken;

  async function createProject(
    name: string,
    organizationId?: string,
    as: AuthenticatedUser = owner,
  ): Promise<string> {
    const res = await authPost(app, '/api/projects', token(as))
      .send({ name, ...(organizationId ? { organizationId } : {}) })
      .expect(201);
    return res.body.data.id as string;
  }

  async function addOrgMember(user: AuthenticatedUser, role: string) {
    await authPost(app, `/api/organizations/${orgId}/members`, token(owner))
      .send({ userId: user.user.id, role })
      .expect(201);
  }

  async function addProjectMember(
    project: string,
    user: AuthenticatedUser,
    role: string,
  ) {
    await authPost(app, `/api/projects/${project}/members`, token(owner))
      .send({ userId: user.user.id, role })
      .expect(201);
  }

  async function createTask(
    project: string,
    as: AuthenticatedUser,
    expected = 201,
  ): Promise<string | undefined> {
    const res = await authPost(app, '/api/tasks', token(as))
      .send({ title: `Tarea de ${as.user.id.slice(0, 4)}`, projectId: project })
      .expect(expected);
    return res.body.data?.id as string | undefined;
  }

  beforeAll(async () => {
    app = await createE2EApp();
    // sequential: parallel logins trip the login rate limiter
    owner = await createTestUser(app);
    manager = await createTestUser(app);
    orgAdmin = await createTestUser(app);
    orgMember = await createTestUser(app);
    qa = await createTestUser(app);
    dev = await createTestUser(app);

    orgId = (
      await authPost(app, '/api/organizations', token(owner))
        .send({ name: `Roles e2e ${Date.now()}` })
        .expect(201)
    ).body.data.id;
    await addOrgMember(manager, 'manager');
    await addOrgMember(orgAdmin, 'admin');
    await addOrgMember(orgMember, 'member');

    projectA = await createProject('Roles A', orgId);
    projectB = await createProject('Roles B', orgId);
    personalProject = await createProject('Roles personal');
    const otherOwner = await createTestUser(app);
    const otherOrg = (
      await authPost(app, '/api/organizations', token(otherOwner))
        .send({ name: `Roles other ${Date.now()}` })
        .expect(201)
    ).body.data.id as string;
    foreignProject = await createProject('Roles foreign', otherOrg, otherOwner);

    await addProjectMember(projectA, dev, 'member');
    await addProjectMember(projectA, qa, 'qa');

    const statuses: Status[] = (
      await authGet(
        app,
        `/api/projects/${projectA}/statuses`,
        token(owner),
      ).expect(200)
    ).body.data;
    doneStatusA = statuses.find((s) => s.isCompleted)!;
    devTask = (await createTask(projectA, dev))!;
  }, 120000);

  afterAll(async () => {
    if (app) {
      await cleanupTestData();
      await closeE2EApp();
    }
  });

  // ─── Organization manager ────────────────────────────────────────

  describe('organization manager', () => {
    it('lists every project of its organization, and only those', async () => {
      const res = await authGet(app, '/api/projects', token(manager)).expect(
        200,
      );
      const ids = (res.body.data as { id: string }[]).map((p) => p.id);
      expect(ids).toEqual(expect.arrayContaining([projectA, projectB]));
      expect(ids).not.toContain(personalProject);
      expect(ids).not.toContain(foreignProject);

      const filtered = await authGet(
        app,
        `/api/projects?organizationId=${orgId}`,
        token(manager),
      ).expect(200);
      expect(
        (filtered.body.data as { id: string }[]).map((p) => p.id).sort(),
      ).toEqual([projectA, projectB].sort());
    });

    it('reads project detail, members, statuses, modules and tasks without membership', async () => {
      for (const path of [
        `/api/projects/${projectB}`,
        `/api/projects/${projectB}/members`,
        `/api/projects/${projectB}/statuses`,
        `/api/projects/${projectB}/modules`,
        `/api/tasks?projectId=${projectA}`,
        `/api/tasks/${devTask}`,
        `/api/comments/task/${devTask}`,
        `/api/projects/${projectA}/requirements`,
      ]) {
        const res = await authGet(app, path, token(manager));
        expect([path, res.status]).toEqual([path, 200]);
      }
    });

    it('sees organization tasks in the unfiltered task list, not foreign ones', async () => {
      const foreignTask = (await createTask(personalProject, owner))!;
      const res = await authGet(
        app,
        '/api/tasks?limit=100',
        token(manager),
      ).expect(200);
      const ids = (res.body.data.data as { id: string }[]).map((t) => t.id);
      expect(ids).toContain(devTask);
      expect(ids).not.toContain(foreignTask);

      // a plain organization member still sees none of them
      const member = await authGet(
        app,
        '/api/tasks?limit=100',
        token(orgMember),
      ).expect(200);
      expect(member.body.data.data).toEqual([]);
    });

    it('is still an outsider for personal and foreign projects', async () => {
      for (const project of [personalProject, foreignProject]) {
        await authGet(app, `/api/projects/${project}`, token(manager)).expect(
          403,
        );
        await createTask(project, manager, 403);
      }
    });

    it("creates tasks and edits, assigns and reviews anyone else's task", async () => {
      const own = await createTask(projectB, manager);
      expect(own).toBeDefined();

      const res = await authPatch(app, `/api/tasks/${devTask}`, token(manager))
        .send({
          title: 'Revisada por el manager',
          statusId: doneStatusA.id,
          assignedToIds: [dev.user.id],
        })
        .expect(200);
      expect(res.body.data).toMatchObject({
        title: 'Revisada por el manager',
        statusId: doneStatusA.id,
      });

      await authPost(app, '/api/comments', token(manager))
        .send({ taskId: devTask, content: 'Vuelve a revisarlo' })
        .expect(201);
    });

    it('never deletes tasks', async () => {
      await authDelete(app, `/api/tasks/${devTask}`, token(manager)).expect(
        403,
      );
    });

    it('creates, edits and links requirements but does not delete them', async () => {
      const req = (
        await authPost(
          app,
          `/api/projects/${projectA}/requirements`,
          token(manager),
        )
          .send({ type: 'functional', title: 'Del manager' })
          .expect(201)
      ).body.data.id as string;
      await authPatch(app, `/api/requirements/${req}`, token(manager))
        .send({ status: 'active' })
        .expect(200);
      await authPost(app, `/api/requirements/${req}/tasks`, token(manager))
        .send({ taskIds: [devTask] })
        .expect(200);
      await authDelete(app, `/api/requirements/${req}`, token(manager)).expect(
        403,
      );
    });

    it('does not manage statuses or project members', async () => {
      await authPost(app, `/api/projects/${projectA}/statuses`, token(manager))
        .send({ name: 'Nuevo estado' })
        .expect(403);
      await authPost(app, `/api/projects/${projectA}/members`, token(manager))
        .send({ userId: orgMember.user.id, role: 'member' })
        .expect(403);
    });

    it('loses access when removed from the organization', async () => {
      const temp = await createTestUser(app);
      await addOrgMember(temp, 'manager');
      await authGet(app, `/api/projects/${projectA}`, token(temp)).expect(200);

      await authDelete(
        app,
        `/api/organizations/${orgId}/members/${temp.user.id}`,
        token(owner),
      ).expect(200);

      await authGet(app, `/api/projects/${projectA}`, token(temp)).expect(403);
      const list = await authGet(app, '/api/projects', token(temp)).expect(200);
      expect(list.body.data).toEqual([]);
    });
  });

  // ─── Organization owner/admin/member keep no project access ──────

  describe('other organization roles (T-06)', () => {
    it.each(['orgAdmin', 'orgMember'] as const)(
      '%s gets no project access from the organization role',
      async (who) => {
        const user = who === 'orgAdmin' ? orgAdmin : orgMember;
        await authGet(app, `/api/projects/${projectA}`, token(user)).expect(
          403,
        );
        await authGet(app, `/api/tasks/${devTask}`, token(user)).expect(403);
        const list = await authGet(app, '/api/projects', token(user)).expect(
          200,
        );
        expect(list.body.data).toEqual([]);
      },
    );
  });

  // ─── Project QA ──────────────────────────────────────────────────

  describe('project qa', () => {
    it('sees only the projects it was added to', async () => {
      const list = await authGet(app, '/api/projects', token(qa)).expect(200);
      expect((list.body.data as { id: string }[]).map((p) => p.id)).toEqual([
        projectA,
      ]);
      await authGet(app, `/api/projects/${projectB}`, token(qa)).expect(403);
      await createTask(projectB, qa, 403);
    });

    it("creates tasks and reviews anyone else's task in its project", async () => {
      await createTask(projectA, qa);
      const res = await authPatch(app, `/api/tasks/${devTask}`, token(qa))
        .send({ statusId: doneStatusA.id, assignedToIds: [dev.user.id] })
        .expect(200);
      expect(res.body.data.statusId).toBe(doneStatusA.id);
    });

    it('does not delete tasks or requirements, nor manage statuses or members', async () => {
      await authDelete(app, `/api/tasks/${devTask}`, token(qa)).expect(403);
      const req = (
        await authPost(app, `/api/projects/${projectA}/requirements`, token(qa))
          .send({ type: 'non_functional', title: 'Del QA' })
          .expect(201)
      ).body.data.id as string;
      await authDelete(app, `/api/requirements/${req}`, token(qa)).expect(403);
      await authPost(app, `/api/projects/${projectA}/statuses`, token(qa))
        .send({ name: 'Estado QA' })
        .expect(403);
      await authPost(app, `/api/projects/${projectA}/members`, token(qa))
        .send({ userId: orgMember.user.id, role: 'member' })
        .expect(403);
    });

    it('appears with role qa in the project members list', async () => {
      const res = await authGet(
        app,
        `/api/projects/${projectA}/members`,
        token(owner),
      ).expect(200);
      const entry = (res.body.data as { userId: string; role: string }[]).find(
        (m) => m.userId === qa.user.id,
      );
      expect(entry?.role).toBe('qa');
    });
  });

  // ─── Existing roles keep their behaviour ─────────────────────────

  describe('effective role in the project list', () => {
    const roles = async (user: AuthenticatedUser) => {
      const res = await authGet(app, '/api/projects', token(user)).expect(200);
      return Object.fromEntries(
        (
          res.body.data as {
            id: string;
            myRole: string | null;
            viaManager: boolean;
          }[]
        ).map((p) => [p.id, { myRole: p.myRole, viaManager: p.viaManager }]),
      );
    };

    it('tells each user its role in every listed project', async () => {
      expect((await roles(owner))[projectA]).toEqual({
        myRole: 'owner',
        viaManager: false,
      });
      expect((await roles(qa))[projectA]).toEqual({
        myRole: 'qa',
        viaManager: false,
      });
      expect((await roles(dev))[projectA]).toEqual({
        myRole: 'member',
        viaManager: false,
      });
    });

    it('marks organization projects seen as manager', async () => {
      const managerRoles = await roles(manager);
      expect(managerRoles[projectA]).toEqual({
        myRole: 'qa',
        viaManager: true,
      });
      expect(managerRoles[projectB]).toEqual({
        myRole: 'qa',
        viaManager: true,
      });
    });
  });

  describe('existing roles', () => {
    it('a member still cannot edit a task created by someone else', async () => {
      const ownerTask = (await createTask(projectA, owner))!;
      await authPatch(app, `/api/tasks/${ownerTask}`, token(dev))
        .send({ title: 'No deberia' })
        .expect(403);
      // ...but edits its own
      await authPatch(app, `/api/tasks/${devTask}`, token(dev))
        .send({ title: 'Mia' })
        .expect(200);
    });

    it('the project owner still deletes tasks', async () => {
      const task = (await createTask(projectA, dev))!;
      await authDelete(app, `/api/tasks/${task}`, token(owner)).expect(200);
    });

    it('rejects unknown roles', async () => {
      await authPost(app, `/api/organizations/${orgId}/members`, token(owner))
        .send({ userId: dev.user.id, role: 'boss' })
        .expect(400);
      await authPost(app, `/api/projects/${projectB}/members`, token(owner))
        .send({ userId: dev.user.id, role: 'tester' })
        .expect(400);
    });
  });
});
