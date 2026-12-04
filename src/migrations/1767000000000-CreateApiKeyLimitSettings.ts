import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Active API key limits a super admin can edit from the admin. Single row
 * (id = 1); while it does not exist the code defaults in API_KEY_LIMITS apply.
 * DDL mirrors what TypeORM synchronize produces for ApiKeyLimitSettings.
 */
export class CreateApiKeyLimitSettings1767000000000 implements MigrationInterface {
  name = 'CreateApiKeyLimitSettings1767000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "api_key_limit_settings" ("id" smallint NOT NULL, "maxActivePerUser" integer NOT NULL, "maxActivePerUserProject" integer NOT NULL, "maxActivePerProject" integer NOT NULL, "updatedById" uuid, "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_api_key_limit_settings_id" PRIMARY KEY ("id"))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "api_key_limit_settings"`);
  }
}
