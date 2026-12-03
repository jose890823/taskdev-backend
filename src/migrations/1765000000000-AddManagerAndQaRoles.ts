import { MigrationInterface, QueryRunner } from 'typeorm';

interface RoleEnumChange {
  table: string;
  type: string;
  added: string;
  /** Values of the type before this migration, in order. */
  previous: string[];
}

export const ROLE_ENUM_CHANGES: RoleEnumChange[] = [
  {
    table: 'organization_members',
    type: 'organization_members_role_enum',
    added: 'manager',
    previous: ['owner', 'admin', 'member'],
  },
  {
    table: 'project_members',
    type: 'project_members_role_enum',
    added: 'qa',
    previous: ['owner', 'admin', 'member', 'viewer'],
  },
];

/**
 * Adds the organization `manager` role (sees and reviews every project of its
 * organization) and the project `qa` role (same powers in its projects).
 *
 * down() rebuilds each type without the new value, and refuses while any
 * member still has it: reassign those members first, so no row is lost.
 */
export class AddManagerAndQaRoles1765000000000 implements MigrationInterface {
  name = 'AddManagerAndQaRoles1765000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const change of ROLE_ENUM_CHANGES) {
      // A database without the type gets the full enum from its entity.
      if (!(await this.typeExists(queryRunner, change.type))) continue;
      await queryRunner.query(
        `ALTER TYPE "public"."${change.type}" ADD VALUE IF NOT EXISTS '${change.added}'`,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const change of ROLE_ENUM_CHANGES) {
      if (!(await this.typeExists(queryRunner, change.type))) continue;
      const inUse = (await queryRunner.query(
        `SELECT 1 FROM "${change.table}" WHERE "role"::text = $1 LIMIT 1`,
        [change.added],
      )) as unknown[];
      if (inUse.length > 0) {
        throw new Error(
          `Cannot revert: some ${change.table} rows still have role '${change.added}'. Reassign them before reverting.`,
        );
      }
    }
    for (const change of ROLE_ENUM_CHANGES) {
      if (!(await this.typeExists(queryRunner, change.type))) continue;
      const values = change.previous.map((v) => `'${v}'`).join(', ');
      await queryRunner.query(
        `ALTER TYPE "public"."${change.type}" RENAME TO "${change.type}_old"`,
      );
      await queryRunner.query(
        `CREATE TYPE "public"."${change.type}" AS ENUM(${values})`,
      );
      await queryRunner.query(
        `ALTER TABLE "${change.table}" ALTER COLUMN "role" DROP DEFAULT`,
      );
      await queryRunner.query(
        `ALTER TABLE "${change.table}" ALTER COLUMN "role" TYPE "public"."${change.type}" USING "role"::text::"public"."${change.type}"`,
      );
      await queryRunner.query(
        `ALTER TABLE "${change.table}" ALTER COLUMN "role" SET DEFAULT 'member'`,
      );
      await queryRunner.query(`DROP TYPE "public"."${change.type}_old"`);
    }
  }

  private async typeExists(
    queryRunner: QueryRunner,
    type: string,
  ): Promise<boolean> {
    const rows = (await queryRunner.query(
      `SELECT 1 FROM pg_type WHERE typname = $1`,
      [type],
    )) as unknown[];
    return rows.length > 0;
  }
}
