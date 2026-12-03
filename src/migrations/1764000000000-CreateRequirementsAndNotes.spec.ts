import {
  CreateRequirementsAndNotes1764000000000,
  NEW_ACTIVITY_TYPES,
} from './1764000000000-CreateRequirementsAndNotes';

function runner(activityEnumExists: boolean) {
  const query = jest.fn((sql: string) =>
    Promise.resolve(
      sql.includes('FROM pg_type')
        ? activityEnumExists
          ? [{ '?': 1 }]
          : []
        : undefined,
    ),
  );
  return { query };
}

const statements = (query: jest.Mock): string[] =>
  query.mock.calls.map((call: unknown[]) => String(call[0]));

describe('CreateRequirementsAndNotes migration', () => {
  it('creates the three tables with their keys, checks and foreign keys', async () => {
    const { query } = runner(true);
    await new CreateRequirementsAndNotes1764000000000().up({ query } as never);
    const sql = statements(query).join('\n');

    expect(sql).toContain('CREATE TABLE "requirements"');
    expect(sql).toContain('CREATE TABLE "task_requirements"');
    expect(sql).toContain('CREATE TABLE "notes"');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "UQ_requirements_project_code" ON "requirements" ("projectId", "code") WHERE "deletedAt" IS NULL',
    );
    expect(sql).toContain(
      'CONSTRAINT "PK_task_requirements" PRIMARY KEY ("requirementId", "taskId")',
    );
    expect(sql).toContain('CONSTRAINT "CHK_notes_single_parent"');
    for (const fk of [
      'FK_requirements_project',
      'FK_requirements_module',
      'FK_task_requirements_requirement',
      'FK_task_requirements_task',
      'FK_notes_requirement',
      'FK_notes_task',
      'FK_notes_author',
    ]) {
      expect(sql).toContain(`ADD CONSTRAINT "${fk}"`);
    }
  });

  it('extends activity_logs_type_enum idempotently when it exists', async () => {
    const { query } = runner(true);
    await new CreateRequirementsAndNotes1764000000000().up({ query } as never);
    const sql = statements(query);

    for (const value of NEW_ACTIVITY_TYPES) {
      expect(sql).toContain(
        `ALTER TYPE "public"."activity_logs_type_enum" ADD VALUE IF NOT EXISTS '${value}'`,
      );
    }
  });

  it('skips the enum change when activity_logs does not exist yet', async () => {
    const { query } = runner(false);
    await new CreateRequirementsAndNotes1764000000000().up({ query } as never);

    expect(statements(query).some((s) => s.startsWith('ALTER TYPE'))).toBe(
      false,
    );
  });

  it('drops tables before their enum types on revert', async () => {
    const { query } = runner(true);
    await new CreateRequirementsAndNotes1764000000000().down({
      query,
    } as never);
    const sql = statements(query);

    expect(sql).toEqual([
      'DROP TABLE IF EXISTS "notes"',
      'DROP TABLE IF EXISTS "task_requirements"',
      'DROP TABLE IF EXISTS "requirements"',
      'DROP TYPE IF EXISTS "public"."requirements_status_enum"',
      'DROP TYPE IF EXISTS "public"."requirements_priority_enum"',
      'DROP TYPE IF EXISTS "public"."requirements_type_enum"',
    ]);
  });
});
