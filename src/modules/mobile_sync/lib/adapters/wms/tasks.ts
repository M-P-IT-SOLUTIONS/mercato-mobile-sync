import type { AdapterContext, MobileSyncAdapter } from '../../types'
import { AdapterRejection } from '../../types'
import { iso, numOr0, readOnlyWmsAdapter, requireFeatures, runCommand, stripServerFields } from './shared'

/**
 * Universal warehouse tasks (docs/wms-tasks-contract.md §9, entityType `wms.task`): receiving, quality, picking,
 * packing, dispatch and transfer. The tasks live in the table `wms_ops_tasks` of the module `wms_ops`, and every
 * action is a command `wms_ops.tasks.*` of that module (the same commands the web panel calls), so the rules
 * (who may do what, four-eyes approval, atomic effects in OM) are written once, there.
 *
 * Push is `update` only, with `payload.action`:
 *   start, complete (`result`), report_exception (`code`, `message?`, `lineKey?`)   - the assigned operator
 *   assign, cancel, reopen, approve, reject, update                                  - managers
 * Permissions: `wms_ops.*` features are checked by the commands; this adapter adds the OM features that the effects
 * of `complete` / `approve` need (the OM commands run from here do not check features themselves).
 */

type Row = Record<string, any> & { id: string; updated_at: Date | string; deleted_at?: Date | string | null }

const TASK_COMMANDS: Record<string, string> = {
  start: 'wms_ops.tasks.start',
  complete: 'wms_ops.tasks.complete',
  report_exception: 'wms_ops.tasks.report-exception',
  assign: 'wms_ops.tasks.assign',
  update: 'wms_ops.tasks.update',
  cancel: 'wms_ops.tasks.cancel',
  reopen: 'wms_ops.tasks.reopen',
  approve: 'wms_ops.tasks.approve',
  reject: 'wms_ops.tasks.reject',
}

/** Actions that never need the version of the record: the operator must not lose to a manager's edit of the priority. */
const VERSION_FREE_ACTIONS = new Set(['start', 'complete', 'report_exception'])

/** OM feature needed for the effects of a task type (receiving/quality book receipts, the others move stock). */
function effectFeature(taskType: string): string {
  return taskType === 'receiving' || taskType === 'quality' ? 'wms.receive_inventory' : 'wms.adjust_inventory'
}

/** Handwritten strokes stay on the server (contract §7): the phone gets role, name, time and refusal only. */
function withoutStrokes(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result ?? null
  const doc = result as Record<string, unknown>
  if (!Array.isArray(doc.signatures)) return doc
  return {
    ...doc,
    signatures: (doc.signatures as Array<Record<string, unknown>>).map((signature) => {
      const { strokes: _strokes, ...rest } = signature
      return rest
    }),
  }
}

const base = readOnlyWmsAdapter<Row>({
  entityType: 'wms.task',
  from: 'wms_ops_tasks r',
  select:
    'r.task_type, r.status, r.priority, r.reference, r.warehouse_id, r.assigned_to, r.source_type, r.source_id, r.source_ref, r.parent_task_id, ' +
    'r.payload, r.result, r.exception, r.approval, r.performed_by, r.created_at, r.started_at, r.completed_at',
  /**
   * Who pulls what: a manager (`wms_ops.manage`) gets every task of the organization, everybody else (the operator) only the tasks
   * assigned to them. Unassigned tasks are not handed out: an operator cannot start or complete them (they are assigned in the web panel).
   * A task that was just handed over to somebody else is still returned to its former assignee (the row arrives with the new owner),
   * so the phone drops it from the queue instead of keeping a stale copy.
   */
  async restrict(ctx) {
    if (await ctx.authorize?.(['wms_ops.manage'])) return null
    return {
      sql:
        "r.assigned_to = ?::uuid or exists (select 1 from wms_ops_task_events e where e.task_id = r.id and e.event_type = 'assigned' and e.data->>'from' = ?)",
      params: [ctx.scope.userId, ctx.scope.userId],
    }
  },
  toFields: (r) => ({
    taskType: r.task_type,
    status: r.status,
    priority: numOr0(r.priority),
    reference: r.reference,
    warehouseId: r.warehouse_id,
    assignedTo: r.assigned_to ?? null,
    sourceType: r.source_type ?? null,
    sourceId: r.source_id ?? null,
    sourceRef: r.source_ref ?? null,
    parentTaskId: r.parent_task_id ?? null,
    payload: r.payload ?? {},
    result: withoutStrokes(r.result),
    exception: r.exception ?? null,
    approval: r.approval ?? null,
    performedBy: r.performed_by ?? null,
    createdAt: iso(r.created_at),
    startedAt: iso(r.started_at),
    completedAt: iso(r.completed_at),
  }),
})

function unsupported(): never {
  throw new AdapterRejection('UNSUPPORTED_OP', 'Operation is not supported for this entity type (use update with an action)')
}

async function taskTypeOf(ctx: AdapterContext, taskId: string): Promise<string> {
  const rows = (await ctx.em.execute(
    'select task_type from wms_ops_tasks where id = ? and tenant_id = ? and organization_id = ? and deleted_at is null',
    [taskId, ctx.scope.tenantId, ctx.scope.organizationId],
  )) as Array<{ task_type: string }>
  if (!rows[0]) throw new AdapterRejection('VALIDATION_ERROR', 'Task not found')
  return rows[0].task_type
}

export const warehouseTaskAdapter: MobileSyncAdapter = {
  ...base,
  readOnly: false,
  // Pull: `wms_ops.execute` (operator) OR `wms_ops.view` (manager). Push: per action (commands check `wms_ops.*`).
  features: { read: ['wms_ops.execute'], write: [] },
  readAlternatives: [['wms_ops.view']],
  supportedOps: ['update'],
  create: unsupported,
  delete: unsupported,
  requiresVersionCheck: (_opType, payload) => !VERSION_FREE_ACTIONS.has(String(payload.action)),
  async update(ctx, serverId, payload) {
    const p = stripServerFields(payload, 'id', 'taskId', 'taskType')
    const action = String(p.action ?? '')
    const commandId = TASK_COMMANDS[action]
    if (!commandId) {
      throw new AdapterRejection('VALIDATION_ERROR', `Unknown action ${JSON.stringify(p.action)} for wms.task`, { field: 'action' })
    }
    if (action === 'complete' || action === 'approve') {
      // The commands below run the OM commands for the effects without feature checks of their own.
      const type = await taskTypeOf(ctx, serverId)
      await requireFeatures(ctx, [effectFeature(type)], `${action} on ${type} tasks`)
    }
    const { action: _action, ...input } = p
    await runCommand(ctx, commandId, { ...input, id: serverId, tenantId: ctx.scope.tenantId, organizationId: ctx.scope.organizationId })
  },
}
