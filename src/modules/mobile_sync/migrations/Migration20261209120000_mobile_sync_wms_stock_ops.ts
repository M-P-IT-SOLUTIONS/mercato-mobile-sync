import { Migration } from '@mikro-orm/migrations'

export class Migration20261209120000_mobile_sync_wms_stock_ops extends Migration {
  override async up(): Promise<void> {
    // Immutable record of stock operations created on phones (entityType wms.stock_op).
    // id = the client UUID, which is also the OM referenceId of the movement(s).
    this.addSql(`create table if not exists "mobile_sync_stock_ops" (
      "id" uuid not null,
      "tenant_id" uuid not null,
      "organization_id" uuid not null,
      "user_id" text not null,
      "kind" text not null,
      "movement_ids" uuid[] not null default '{}',
      "variance_qty" numeric(16,4) null,
      "created_at" timestamptz not null default clock_timestamp(),
      constraint "mobile_sync_stock_ops_pkey" primary key ("id")
    );`)
    this.addSql(`create index if not exists "mobile_sync_stock_ops_scope_idx"
      on "mobile_sync_stock_ops" ("tenant_id", "organization_id", "created_at");`)
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "mobile_sync_stock_ops";`)
  }
}
