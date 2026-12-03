import {
  AddManagerAndQaRoles1765000000000,
  ROLE_ENUM_CHANGES,
} from './1765000000000-AddManagerAndQaRoles';
import { OrganizationRole } from '../modules/organizations/entities/organization-member.entity';
import { ProjectRole } from '../modules/projects/entities/project-member.entity';

function runner(opts: { typesExist?: boolean; inUse?: boolean } = {}) {
  const { typesExist = true, inUse = false } = opts;
  const query = jest.fn((sql: string) =>
    Promise.resolve(
      sql.includes('FROM pg_type')
        ? typesExist
          ? [{ '?': 1 }]
          : []
        : sql.includes('LIMIT 1')
          ? inUse
            ? [{ '?': 1 }]
            : []
          : undefined,
    ),
  );
  return { query };
}

const statements = (query: jest.Mock): string[] =>
  query.mock.calls.map((call: unknown[]) => String(call[0]));

describe('AddManagerAndQaRoles migration', () => {
  const migration = new AddManagerAndQaRoles1765000000000();

  it('adds manager and qa to the existing role enums, idempotently', async () => {
    const { query } = runner();
    await migration.up({ query } as never);
    const sql = statements(query);

    expect(sql).toContain(
      `ALTER TYPE "public"."organization_members_role_enum" ADD VALUE IF NOT EXISTS 'manager'`,
    );
    expect(sql).toContain(
      `ALTER TYPE "public"."project_members_role_enum" ADD VALUE IF NOT EXISTS 'qa'`,
    );
  });

  it('does nothing when the enum types do not exist yet', async () => {
    const { query } = runner({ typesExist: false });
    await migration.up({ query } as never);
    expect(statements(query).some((s) => s.startsWith('ALTER'))).toBe(false);
  });

  it('down rebuilds each type with its previous values and default', async () => {
    const { query } = runner();
    await migration.down({ query } as never);
    const sql = statements(query).join('\n');

    expect(sql).toContain(
      `CREATE TYPE "public"."organization_members_role_enum" AS ENUM('owner', 'admin', 'member')`,
    );
    expect(sql).toContain(
      `CREATE TYPE "public"."project_members_role_enum" AS ENUM('owner', 'admin', 'member', 'viewer')`,
    );
    expect(sql).toContain(
      `ALTER TABLE "project_members" ALTER COLUMN "role" SET DEFAULT 'member'`,
    );
    expect(sql).toContain(`DROP TYPE "public"."project_members_role_enum_old"`);
  });

  it('down refuses while a member still has a new role, changing nothing', async () => {
    const { query } = runner({ inUse: true });
    await expect(migration.down({ query } as never)).rejects.toThrow(
      "still have role 'manager'",
    );
    expect(statements(query).some((s) => s.startsWith('ALTER'))).toBe(false);
  });

  it('matches the entity enums', () => {
    const [org, project] = ROLE_ENUM_CHANGES;
    expect([...org.previous, org.added]).toEqual(
      Object.values(OrganizationRole),
    );
    expect([...project.previous, project.added]).toEqual(
      Object.values(ProjectRole),
    );
  });
});
