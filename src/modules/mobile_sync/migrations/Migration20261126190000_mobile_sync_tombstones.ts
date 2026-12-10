import { Migration } from '@mikro-orm/migrations'

export class Migration20261126190000_mobile_sync_tombstones extends Migration {
  override async up(): Promise<void> {
    // OM hard-deletes comments, so pull needs its own record of deletions.
    this.addSql(`create table if not exists "mobile_sync_tombstones" (
      "tenant_id" uuid not null,
      "organization_id" uuid not null,
      "entity_type" text not null,
      "server_id" uuid not null,
      "deleted_at" timestamptz not null default clock_timestamp(),
      constraint "mobile_sync_tombstones_pkey" primary key ("tenant_id", "entity_type", "server_id")
    );`)
    this.addSql(`create index if not exists "mobile_sync_tombstones_cursor_idx"
      on "mobile_sync_tombstones" ("tenant_id", "organization_id", "entity_type", "deleted_at", "server_id");`)
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "mobile_sync_tombstones";`)
  }
}
