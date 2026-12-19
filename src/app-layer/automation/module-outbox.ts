/**
 * The transactional outbox for module events (Inflect Business P02.3b;
 * contract D16 in `docs/inflect-business/module-contracts.md`).
 *
 * A module's change, its audit row and its event commit together or not at
 * all: `appendModuleEvent` takes the CALLER'S transaction client, so the event
 * exists exactly when the change it reports committed, and a change rolled
 * back leaves no event to act on. The event carries identifiers only (the
 * module, the job that consumes it, a model name and a row id), never the
 * record's content: the consumer reloads the record, under a context read when
 * it runs.
 *
 *   change + logEvent + appendModuleEvent   ── one transaction
 *            │ commit
 *   module-outbox-dispatch (every minute)    ── publishes committed rows once,
 *            │ enqueue(jobName, ids)            only while the module is held
 *   executor registry admission              ── held NOW, rules not newer
 *            │
 *   consumer job: effect + consumeModuleEventInTx   ── one transaction
 *
 * Four rules each one careless edit from being undone:
 *
 *   - **Only an event a published contract declares** (microservice enabler
 *     E1). The module's contract for the consumer and the entity type
 *     (`src/lib/modules/<m>/events.ts`) is resolved first, and the row records
 *     its name and version; an event no contract declares is refused. The
 *     contracts are published as `docs/inflect-business/module-events.asyncapi.json`.
 *   - **Only inside a tenant transaction holding the module.** The row policy
 *     `module_visibility` admits the insert only when the transaction's
 *     context holds the module, and this writer refuses first, by the same
 *     answer a module's data gate gives (404, `MODULE_NOT_GRANTED`).
 *   - **A module's event is consumed by a job of that module** (`crm-…` /
 *     `erp-…`), held here and by a CHECK, so the executor registry's
 *     admission applies to every consumer.
 *   - **A consumer applies an event once.** `consumeModuleEventInTx` stamps the
 *     row conditionally in the transaction of the consumer's own effect; a job
 *     that runs twice (a retry, a duplicate delivery) finds it stamped and
 *     rolls its second effect back.
 */
import type { PrismaTx } from '@/lib/db-context';
import { configurationError, notFound } from '@/lib/errors/types';
import { MODULE_NOT_GRANTED, MODULE_POLICY_REVISION, moduleOfJobName, type GrantedModuleId } from '@/lib/modules/gate';
import { moduleEventContractFor } from '@/lib/modules/event-contracts';
import type { RequestContext } from '../types';

/** The longest model name or row id an event may name. */
const MAX_IDENTIFIER_LENGTH = 200;

export interface ModuleEventInput {
    /** The module whose event this is. */
    readonly owner: GrantedModuleId;
    /** The module job that consumes it, named for the module (`crm-…` / `erp-…`). */
    readonly jobName: string;
    /** The module's model the event is about, by name. */
    readonly entityType: string;
    /** The row of that model, by id. */
    readonly entityId: string;
}

/** The payload the dispatcher hands a module's consumer job. */
export interface ModuleEventJobPayload {
    readonly tenantId: string;
    readonly outboxEventId: string;
    readonly entityType: string;
    readonly entityId: string;
    /** The writer's `MODULE_POLICY_REVISION`; the registry refuses one newer than its own. */
    readonly policyRevision: number;
    /**
     * The published contract the event follows and its version (E1). Absent
     * on an event written before contracts were recorded.
     */
    readonly eventName?: string;
    readonly eventVersion?: number;
}

const isIdentifier = (value: unknown): value is string =>
    typeof value === 'string' && value.trim() !== '' && value.length <= MAX_IDENTIFIER_LENGTH;

/**
 * Record a module event in the caller's transaction. Call it with the same
 * `db` the change and its `logEvent` were written through.
 */
export async function appendModuleEvent(
    db: PrismaTx,
    ctx: RequestContext,
    input: ModuleEventInput,
): Promise<{ id: string }> {
    if (
        moduleOfJobName(input.jobName) !== input.owner ||
        !isIdentifier(input.entityType) ||
        !isIdentifier(input.entityId)
    ) {
        throw configurationError('A module event names a background job of its own module and one of its own records.');
    }
    const contract = moduleEventContractFor(input.owner, input.jobName, input.entityType);
    if (contract === null) {
        throw configurationError('A module event follows a contract its module publishes (src/lib/modules/<module>/events.ts).');
    }
    if (!(ctx.heldModules ?? []).includes(input.owner)) {
        throw notFound('Not Found', { reason: MODULE_NOT_GRANTED });
    }
    return db.moduleOutboxEvent.create({
        data: {
            tenantId: ctx.tenantId,
            module: input.owner,
            jobName: input.jobName,
            entityType: input.entityType,
            entityId: input.entityId,
            policyRevision: MODULE_POLICY_REVISION,
            eventName: contract.name,
            eventVersion: contract.version,
        },
        select: { id: true },
    });
}

/**
 * Stamp an event consumed, in the transaction of the consumer's own effect.
 * `true` once, for the first run to commit; `false` for an event already
 * consumed, not yet published, held back, of another workspace, or of a module
 * the context does not hold. A consumer that gets `false` makes no change:
 * throw, so the transaction (and its effect) rolls back.
 */
export async function consumeModuleEventInTx(db: PrismaTx, ctx: RequestContext, outboxEventId: string): Promise<boolean> {
    const stamped = await db.moduleOutboxEvent.updateMany({
        where: { id: outboxEventId, tenantId: ctx.tenantId, publishedAt: { not: null }, consumedAt: null },
        data: { consumedAt: new Date() },
    });
    return stamped.count === 1;
}
