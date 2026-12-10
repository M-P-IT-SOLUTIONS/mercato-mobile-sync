import { Migration } from '@mikro-orm/migrations'

export class Migration20261126180000_mobile_sync extends Migration {
  override async up(): Promise<void> {
    // Idempotency registry: one row per processed client operation (opId).
    this.addSql(`create table if not exists "mobile_sync_operations" (
      "id" uuid not null default gen_random_uuid(),
      "tenant_id" uuid not null,
      "user_id" text not null,
      "op_id" uuid not null,
      "request_hash" text not null,
      "result" jsonb not null,
      "created_at" timestamptz not null default now(),
      constraint "mobile_sync_operations_pkey" primary key ("id"),
      constraint "mobile_sync_operations_op_unique" unique ("tenant_id", "user_id", "op_id")
    );`)
    // Client id <-> Open Mercato id. OM assigns its own ids on create.
    this.addSql(`create table if not exists "mobile_sync_id_map" (
      "tenant_id" uuid not null,
      "organization_id" uuid not null,
      "entity_type" text not null,
      "client_id" uuid not null,
      "server_id" uuid not null,
      "created_at" timestamptz not null default now(),
      constraint "mobile_sync_id_map_pkey" primary key ("tenant_id", "entity_type", "client_id"),
      constraint "mobile_sync_id_map_server_unique" unique ("tenant_id", "entity_type", "server_id")
    );`)
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "mobile_sync_id_map";`)
    this.addSql(`drop table if exists "mobile_sync_operations";`)
  }
}
