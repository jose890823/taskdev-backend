import { MigrationInterface, QueryRunner } from 'typeorm';

export const NEW_ACTIVITY_TYPES = [
  'requirement_created',
  'requirement_completed',
  'requirement_task_linked',
  'requirement_task_unlinked',
] as const;

/**
 * Requirements per project (RF/RNF), the free task <-> requirement link and
 * notes on requirements and tasks. DDL mirrors what TypeORM synchronize
 * produces for the entities, so dev (synchronize) and prod (migrations) match.
 *
 * down() keeps the added activity_logs_type_enum values: Postgres cannot drop
 * enum values, and keeping them is harmless.
 */
export class CreateRequirementsAndNotes1764000000000 implements MigrationInterface {
  name = 'CreateRequirementsAndNotes1764000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');

    await queryRunner.query(
      `CREATE TYPE "public"."requirements_type_enum" AS ENUM('functional', 'non_functional')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."requirements_priority_enum" AS ENUM('low', 'medium', 'high', 'urgent')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."requirements_status_enum" AS ENUM('draft', 'active', 'done', 'discarded')`,
    );
    await queryRunner.query(`
      CREATE TABLE "requirements" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "projectId" uuid NOT NULL,
        "moduleId" uuid,
        "code" character varying(30) NOT NULL,
        "type" "public"."requirements_type_enum" NOT NULL,
        "title" character varying(500) NOT NULL,
        "description" text,
        "acceptanceCriteria" text,
        "priority" "public"."requirements_priority_enum" NOT NULL DEFAULT 'medium',
        "status" "public"."requirements_status_enum" NOT NULL DEFAULT 'draft',
        "position" integer NOT NULL DEFAULT '0',
        "createdById" uuid NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        CONSTRAINT "PK_requirements_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_requirements_project_code" ON "requirements" ("projectId", "code") WHERE "deletedAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_requirements_module" ON "requirements" ("moduleId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_requirements_project_position" ON "requirements" ("projectId", "position")`,
    );

    await queryRunner.query(`
      CREATE TABLE "task_requirements" (
        "requirementId" uuid NOT NULL,
        "taskId" uuid NOT NULL,
        "createdById" uuid,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_task_requirements" PRIMARY KEY ("requirementId", "taskId")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_task_requirements_task" ON "task_requirements" ("taskId")`,
    );

    await queryRunner.query(`
      CREATE TABLE "notes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "requirementId" uuid,
        "taskId" uuid,
        "createdById" uuid NOT NULL,
        "content" text NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        CONSTRAINT "CHK_notes_single_parent" CHECK (("requirementId" IS NOT NULL AND "taskId" IS NULL) OR ("requirementId" IS NULL AND "taskId" IS NOT NULL)),
        CONSTRAINT "PK_notes_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_notes_task_created" ON "notes" ("taskId", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_notes_requirement_created" ON "notes" ("requirementId", "createdAt")`,
    );

    await queryRunner.query(
      `ALTER TABLE "requirements" ADD CONSTRAINT "FK_requirements_project" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "requirements" ADD CONSTRAINT "FK_requirements_module" FOREIGN KEY ("moduleId") REFERENCES "project_modules"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_requirements" ADD CONSTRAINT "FK_task_requirements_requirement" FOREIGN KEY ("requirementId") REFERENCES "requirements"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_requirements" ADD CONSTRAINT "FK_task_requirements_task" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notes" ADD CONSTRAINT "FK_notes_requirement" FOREIGN KEY ("requirementId") REFERENCES "requirements"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notes" ADD CONSTRAINT "FK_notes_task" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notes" ADD CONSTRAINT "FK_notes_author" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // A database whose activity_logs table does not exist yet gets the full
    // enum when that table is created; nothing to extend here.
    const activityEnum = (await queryRunner.query(
      `SELECT 1 FROM pg_type WHERE typname = 'activity_logs_type_enum'`,
    )) as unknown[];
    if (activityEnum.length === 0) return;
    for (const value of NEW_ACTIVITY_TYPES) {
      await queryRunner.query(
        `ALTER TYPE "public"."activity_logs_type_enum" ADD VALUE IF NOT EXISTS '${value}'`,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "notes"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "task_requirements"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "requirements"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."requirements_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."requirements_priority_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."requirements_type_enum"`,
    );
  }
}
