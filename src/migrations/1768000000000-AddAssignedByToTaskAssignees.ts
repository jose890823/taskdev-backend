import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Records who assigned each person to a task. Existing assignments keep a
 * NULL assigner: who made them was never stored, so it is not guessed here.
 * DDL mirrors what TypeORM synchronize produces for TaskAssignee.assignedBy.
 */
export class AddAssignedByToTaskAssignees1768000000000 implements MigrationInterface {
  name = 'AddAssignedByToTaskAssignees1768000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "task_assignees" ADD COLUMN IF NOT EXISTS "assignedById" uuid`,
    );
    await queryRunner.query(
      `DO $$ BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_8ce91a890060483c2450a9e0aba') THEN
           ALTER TABLE "task_assignees" ADD CONSTRAINT "FK_8ce91a890060483c2450a9e0aba"
             FOREIGN KEY ("assignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
         END IF;
       END $$`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "task_assignees" DROP CONSTRAINT IF EXISTS "FK_8ce91a890060483c2450a9e0aba"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignees" DROP COLUMN IF EXISTS "assignedById"`,
    );
  }
}
