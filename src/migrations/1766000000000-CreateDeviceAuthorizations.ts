import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Device login requests (OAuth 2.0 Device Authorization Grant, RFC 8628).
 * DDL mirrors what TypeORM synchronize produces for DeviceAuthorization.
 * Issued device sessions live in the existing active_sessions table.
 */
export class CreateDeviceAuthorizations1766000000000 implements MigrationInterface {
  name = 'CreateDeviceAuthorizations1766000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."device_authorizations_status_enum" AS ENUM('pending', 'approved', 'denied', 'consumed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "device_authorizations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "deviceCodeHash" character varying(64) NOT NULL, "userCode" character varying(8) NOT NULL, "clientName" character varying(100), "requestIp" character varying(45), "requestUserAgent" character varying(500), "status" "public"."device_authorizations_status_enum" NOT NULL DEFAULT 'pending', "userId" uuid, "interval" integer NOT NULL DEFAULT '5', "expiresAt" TIMESTAMP NOT NULL, "lastPolledAt" TIMESTAMP, "decidedAt" TIMESTAMP, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_device_authorizations_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_device_authorizations_ip_created" ON "device_authorizations" ("requestIp", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_device_authorizations_pending_user_code" ON "device_authorizations" ("userCode") WHERE "status" = 'pending'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_device_authorizations_device_code" ON "device_authorizations" ("deviceCodeHash")`,
    );
    await queryRunner.query(
      `ALTER TABLE "device_authorizations" ADD CONSTRAINT "FK_device_authorizations_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "device_authorizations"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."device_authorizations_status_enum"`,
    );
  }
}
