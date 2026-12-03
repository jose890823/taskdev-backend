import { CreateDeviceAuthorizations1766000000000 } from './1766000000000-CreateDeviceAuthorizations';

const statements = (query: jest.Mock): string[] =>
  query.mock.calls.map((call: unknown[]) => String(call[0]));

describe('CreateDeviceAuthorizations migration', () => {
  const migration = new CreateDeviceAuthorizations1766000000000();

  it('creates the table with hashed device codes and unique pending user codes', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    await migration.up({ query } as never);
    const sql = statements(query).join('\n');

    expect(sql).toContain('CREATE TABLE "device_authorizations"');
    expect(sql).toContain('"deviceCodeHash" character varying(64) NOT NULL');
    expect(sql).not.toMatch(/"deviceCode" /);
    expect(sql).toContain(
      `CREATE UNIQUE INDEX "UQ_device_authorizations_pending_user_code" ON "device_authorizations" ("userCode") WHERE "status" = 'pending'`,
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "UQ_device_authorizations_device_code"',
    );
    expect(sql).toContain('ON DELETE CASCADE');
  });

  it('down drops the table, then its enum type', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    await migration.down({ query } as never);
    expect(statements(query)).toEqual([
      'DROP TABLE IF EXISTS "device_authorizations"',
      'DROP TYPE IF EXISTS "public"."device_authorizations_status_enum"',
    ]);
  });
});
