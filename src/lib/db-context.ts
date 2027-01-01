import { PrismaClient } from '@prisma/client';
import { TENANT_TX_OPTIONS, TENANT_TX_TIMEOUT_MS } from '@/lib/db/concurrency-limits';
import { prisma, prismaRead } from './prisma';
import type { RequestContext } from '@/app-layer/types';
import {
    runWithAuditContext,
    type PriorStateReader,
    type SoftDeleteWriter,
} from './audit-context';
import { KEK_BYPASS_SOURCES, isKekBypassSource } from './db/kek-bypass-sources';
import { heldModulesSetting, modulesReadableBy } from '@/lib/modules/gate';
import { endSharedRead, inReadTransaction, JOIN_WITHIN_MS } from '@/lib/db/shared-read';
import { taskAudiencesOf, taskAudiencesSetting } from '@/lib/modules/task-audiences';

export type PrismaTx = Omit<
    PrismaClient,
    '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

/**
 * A {@link PriorStateReader} bound to ONE transaction.
 *
 * The audit extension calls this to learn what a row looked like before the
 * write it is auditing, so `changedFields` can name the fields that actually
 * changed rather than the keys the caller happened to send.
 *
 * ═══ WHY IT IS BUILT HERE AND NOWHERE ELSE ═══
 *
 * `tx` is the only client that is BOTH inside this transaction and under the
 * RLS posture the caller just established — `SET LOCAL ROLE app_user` plus a
 * transaction-scoped `app.tenant_id`. A Prisma query extension is handed no
 * client at all, and the obvious workaround — reaching for the module-scope
 * singleton — would read a different snapshot on a different connection as the
 * OWNING role, which bypasses RLS. Rows belonging to other tenants would then
 * be written into this tenant's audit row as `before`. An audit improvement
 * that leaks across tenants is worse than the imprecision it set out to fix.
 *
 * FAILS TO NULL, NEVER THROWS. A prior-state read decorates an audit row; the
 * write it describes has to stand whether or not the read succeeds. A `where`
 * naming no row, a model the delegate does not carry, a read RLS refuses —
 * each becomes "no prior state", which the extension then reports honestly
 * instead of recording as "nothing changed".
 */
/**
 * The soft delete, performed on `tx` — #5287.
 *
 * Built here for the reason the block above gives in full: `tx` is the only
 * client both inside this transaction and under the RLS posture the caller
 * established, and a Prisma query extension is handed no client at all
 * (measured: `this` in a query handler is the arguments, and
 * `getExtensionContext` yields nothing usable there).
 *
 * DOES NOT SWALLOW. `priorStateReaderFor` fails to null because a prior-state
 * read only decorates an audit row; this IS the write the caller asked for, so
 * a failure must reach them.
 */
function softDeleteWriterFor(tx: PrismaTx): SoftDeleteWriter {
    return async (model, args, many) => {
        const delegate = (tx as unknown as Record<string, unknown>)[
            model.charAt(0).toLowerCase() + model.slice(1)
        ] as {
            update?: (a: unknown) => Promise<unknown>;
            updateMany?: (a: unknown) => Promise<unknown>;
        } | undefined;
        const op = many ? delegate?.updateMany : delegate?.update;
        if (!op) {
            // The transaction client cannot reach this model, so the delete
            // cannot be honoured inside it. Refusing beats writing somewhere
            // else, which is the defect being fixed.
            throw new Error(
                `softDeleteWriter: transaction client carries no `
                    + `${many ? 'updateMany' : 'update'} for ${model}`,
            );
        }
        return op(args);
    };
}

function priorStateReaderFor(tx: PrismaTx): PriorStateReader {
    return async (model, where) => {
        try {
            const delegate = (tx as unknown as Record<string, unknown>)[
                model.charAt(0).toLowerCase() + model.slice(1)
            ] as { findFirst?: (a: unknown) => Promise<unknown> } | undefined;
            if (!delegate?.findFirst) return null;
            return ((await delegate.findFirst({ where })) as Record<string, unknown> | null) ?? null;
        } catch {
            return null;
        }
    };
}

/**
 * Runs a function within a Prisma transaction where the Postgres session
 * variable `app.tenant_id` is set to the provided tenantId.
 * 
 * Because RLS policies are FORCED, any query reading/writing to tenant-scoped
 * tables inside this callback will automatically have its results filtered to
 * the specified tenant.
 * 
 * Also binds audit context so the Prisma middleware can correlate writes.
 * 
 * @see runInTenantContext — preferred API for usecases (accepts full RequestContext)
 */
export async function withTenantDb<T>(
    tenantId: string,
    callback: (tx: PrismaTx) => Promise<T>,
    customPrisma?: PrismaClient // used for testing to dependency-inject the client
): Promise<T> {
    const p = customPrisma || prisma;

    // Bind audit context so middleware can access tenantId
    return runWithAuditContext({ tenantId, source: 'api' }, () =>
        p.$transaction(async (tx) => {
            // Drop superuser privileges to ensure RLS policies are enforced
            await tx.$executeRaw`SET LOCAL ROLE app_user`;
            // Use SET LOCAL to scope the variable to the current transaction.
            // It automatically resets when the transaction commits or rolls back.
            // $executeRaw safely parameterizes the value.
            await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
            // RE-BOUND INSIDE THE TRANSACTION, because `tx` does not exist
            // until here. The outer binding carries the identifiers middleware
            // needs before the transaction opens; this adds the one thing that
            // can only come from inside it. Nesting SHADOWS rather than merges,
            // so every field is restated.
            return runWithAuditContext(
                {
                    tenantId,
                    source: 'api',
                    readPriorState: priorStateReaderFor(tx),
                    softDeleteWrite: softDeleteWriterFor(tx),
                },
                () => callback(tx),
            );
        }, TENANT_TX_OPTIONS)
    ) as Promise<T>;
}

/**
 * Preferred usecase-level helper. Accepts a full RequestContext and:
 * 1. Sets `app.tenant_id` for RLS enforcement (via withTenantDb)
 * 2. Sets `app.request_id` for log/audit correlation
 * 3. Binds full audit context (tenantId + userId + requestId) for middleware
 *
 * Usage:
 * ```ts
 * export async function listAssets(ctx: RequestContext) {
 *     return runInTenantContext(ctx, (db) => AssetRepository.list(db, ctx));
 * }
 * ```
 */
export async function runInTenantContext<T>(
    ctx: RequestContext,
    callback: (db: PrismaTx) => Promise<T>,
    options?: { customPrisma?: PrismaClient; timeout?: number; maxWait?: number }
): Promise<T> {
    const p = options?.customPrisma || prisma;
    // Defaults DECLARED, not inherited (#3266). `{}` here meant Prisma's
    // 2000 ms `maxWait` at 1010 of 1018 call sites; a per-call override
    // still wins. See src/lib/db/concurrency-limits.ts for the derivation.
    const txOptions: { timeout?: number; maxWait?: number } = { ...TENANT_TX_OPTIONS };
    if (options?.timeout) txOptions.timeout = options.timeout;
    if (options?.maxWait) txOptions.maxWait = options.maxWait;

    await endSharedRead();

    // Bind full audit context so middleware can access tenantId, userId, requestId
    return runWithAuditContext(
        {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            requestId: ctx.requestId,
            source: 'api',
        },
        () =>
            p.$transaction(async (tx) => {
                // ONE round-trip for the whole binding (PR3 perf, and the launch
                // load of PM's part 9): `set_config('role', …, true)` is
                // `SET LOCAL ROLE` in a form that can stand beside the others.
                // RLS isolation is unchanged: the same transaction-local
                // `app_user` role, `app.tenant_id` (the RLS predicate) and
                // `app.request_id` (audit correlation), set before the first
                // statement that touches a table. A page opens several such
                // contexts, and every one of them paid three round-trips.
                // P02.2a: the request's held modules ride the same round trip,
                // for the task engine's `module_visibility` row policy. P05.1a:
                // only those whose `view` key the person holds
                // (`modulesReadableBy`), and the person, for `task_visible_to`
                // (a module task private to one person). P22: the audiences the
                // request belongs to, for `task_audience` (a group's task).
                await tx.$executeRaw`SELECT set_config('role', 'app_user', true), set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.request_id', ${ctx.requestId}, true), set_config('app.held_modules', ${heldModulesSetting(modulesReadableBy(ctx.heldModules, ctx.appPermissions))}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true), set_config('app.task_audiences', ${taskAudiencesSetting(taskAudiencesOf(ctx))}, true)`;
                // RE-BOUND INSIDE THE TRANSACTION, because `tx` does not exist
                // until here. The outer binding carries the identifiers middleware
                // needs before the transaction opens; this adds the one thing that
                // can only come from inside it. Nesting SHADOWS rather than merges,
                // so every field is restated.
                return runWithAuditContext(
                    {
                        tenantId: ctx.tenantId,
                        actorUserId: ctx.userId,
                        requestId: ctx.requestId,
                        source: 'api',
                        readPriorState: priorStateReaderFor(tx),
                        softDeleteWrite: softDeleteWriterFor(tx),
                    },
                    () => callback(tx),
                );
            }, txOptions)
    ) as Promise<T>;
}


/**
 * Read-replica variant of {@link runInTenantContext}, for reads where
 * replication lag is acceptable: dashboards, aggregations, reporting.
 *
 * Identical RLS posture (sets `app_user` role + `app.tenant_id` /
 * `app.request_id`) but:
 *   1. Opens the transaction on `prismaRead` — the replica client when
 *      `DATABASE_READ_URL` is set; otherwise `prismaRead === prisma` and
 *      this is transparently identical to `runInTenantContext` (single-DB
 *      mode / the safe rollback when the replica is unset).
 *   2. Marks the transaction `READ ONLY`, so a write accidentally routed
 *      into a read context fails fast — enforcing the "no writes on the
 *      replica path" rule at runtime, not just in review.
 *
 * NEVER use for read-after-write, auth, session, or billing reads — those
 * MUST stay on the primary via `runInTenantContext`. See
 * docs/database-routing.md. A read that a screen repeats right after its own
 * write, and that never writes itself, may say `primary: true`: the same
 * read-only transaction, on the primary.
 *
 * ```ts
 * export async function getControlDashboard(ctx: RequestContext) {
 *     return runInTenantReadContext(ctx, (db) => ControlRepository.dashboard(db, ctx));
 * }
 * ```
 */
export async function runInTenantReadContext<T>(
    ctx: RequestContext,
    callback: (db: PrismaTx) => Promise<T>,
    options?: { timeout?: number; maxWait?: number; primary?: boolean }
): Promise<T> {
    // Defaults DECLARED, not inherited (#3266). `{}` here meant Prisma's
    // 2000 ms `maxWait` at 1010 of 1018 call sites; a per-call override
    // still wins. See src/lib/db/concurrency-limits.ts for the derivation.
    const txOptions: { timeout?: number; maxWait?: number } = { ...TENANT_TX_OPTIONS };
    if (options?.timeout) txOptions.timeout = options.timeout;
    if (options?.maxWait) txOptions.maxWait = options.maxWait;
    // One and the same client while no replica is configured.
    const client = options?.primary ? prisma : prismaRead;

    return runWithAuditContext(
        {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            requestId: ctx.requestId,
            source: 'api',
        },
        () => {
            const held = heldModulesSetting(modulesReadableBy(ctx.heldModules, ctx.appPermissions));
            const audiences = taskAudiencesSetting(taskAudiencesOf(ctx));
            const open = (use: (tx: PrismaTx) => Promise<unknown>, shared: boolean): Promise<unknown> =>
                client.$transaction(async (tx) => {
                    // The same bindings as `runInTenantContext` (P02.2a, P05.1a, P22),
                    // and `transaction_read_only`, which is SET TRANSACTION READ ONLY
                    // in the form that shares the round-trip: from here on Postgres
                    // refuses a write, and nothing can turn it off again once a table
                    // has been read. set_config() itself is allowed in a read-only
                    // transaction (it changes session state, not tables).
                    await tx.$executeRaw`SELECT set_config('role', 'app_user', true), set_config('transaction_read_only', 'on', true), set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.request_id', ${ctx.requestId}, true), set_config('app.held_modules', ${held}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true), set_config('app.task_audiences', ${audiences}, true)`;
                    return use(tx);
                }, shared ? { ...txOptions, timeout: (txOptions.timeout ?? TENANT_TX_TIMEOUT_MS) + JOIN_WITHIN_MS } : txOptions);
            // Every value bound above is in it, so a read only ever joins a
            // transaction bound to exactly what it would bind itself. Whoever
            // asks for limits of its own has a transaction of its own.
            const bound = JSON.stringify([ctx.tenantId, ctx.requestId, held, ctx.userId ?? '', audiences, client === prismaRead, options?.timeout ?? null, options?.maxWait ?? null]);
            return inReadTransaction(bound, open, callback);
        }
    );
}

/**
 * Tenant context for a background job — the same RLS posture as
 * {@link runInTenantContext}, without a `RequestContext` to build.
 *
 * ## Why a job needs its own door
 *
 * `runJob` binds the OBSERVABILITY request context (`lib/observability/
 * context.ts`) — an AsyncLocalStorage store carrying `requestId`, `route`,
 * and `tenantId` for logs and traces. The Prisma extensions read a DIFFERENT
 * store, the audit context in `lib/audit-context.ts`. Two stores, no bridge
 * between them, and nothing in a job's shape makes that visible: a job with a
 * perfectly good `tenantId` on its payload still leaves `getAuditContext()`
 * undefined for every query it makes.
 *
 * What that costs, in the order an operator notices it:
 *
 *   1. **No RLS.** The connection never becomes `app_user` and
 *      `app.tenant_id` is never set, so `superuser_bypass` matches and the
 *      database enforces nothing. An unattended bulk write is left standing
 *      on its application-layer `where` clause alone — for the one class of
 *      code where "one layer is enough" is least defensible.
 *   2. **No auto-audit.** `lib/prisma.ts`'s audit extension returns early
 *      when the audit context carries no `tenantId`, so a job's writes are
 *      absent from the trail its API-path equivalents land in.
 *   3. **A `missing_tenant_context` warn per write**, which is the tripwire
 *      correctly reporting 1 and 2.
 *
 * ## Why not just label the job
 *
 * The reflex fix is `runWithAuditContext({ tenantId, source: 'job' }, …)`.
 * That silences the tripwire and fixes nothing: `'job'` is a
 * {@link KEK_BYPASS_SOURCES} label, so the encryption middleware stops
 * resolving the tenant DEK. Encrypted reads come back `null`, encrypted
 * writes get sealed under the global KEK, and neither failure is loud. This
 * function REFUSES those labels at the door rather than documenting the
 * hazard and hoping.
 *
 * Pass `source` as the JOB'S OWN NAME (`'calendar-push'`). It reaches the audit
 * trail as `metadataJson.source`, so the row says which unattended writer
 * touched the tenant — the thing `'api'` would actively misreport.
 *
 * ## What it costs, and when NOT to use it
 *
 * This opens a transaction. Hold it around the WRITE, never around an
 * out-of-process round trip — a scanner call or an HTTP fetch inside here
 * pins a Postgres backend, and through PgBouncer a pooled server connection,
 * for its whole duration.
 *
 * It is also the wrong tool for a genuinely cross-tenant sweep. One tenant id
 * is a precondition, not a formality: a sweep that iterates every tenant
 * wants `runWithoutRls({ reason: 'cross-tenant-sweep' })`, which says so.
 */
export async function runInTenantJobContext<T>(
    job: {
        tenantId: string;
        /** The job's own name. Never a {@link KEK_BYPASS_SOURCES} label. */
        source: string;
        /** Operator or system actor to attribute writes to, when there is one. */
        actorUserId?: string | null;
        /** Correlation id — `runJob`'s `jobRunId` unless the trigger had one. */
        requestId?: string | null;
    },
    callback: (db: PrismaTx) => Promise<T>,
    options?: { customPrisma?: PrismaClient; timeout?: number; maxWait?: number }
): Promise<T> {
    if (!job.tenantId) {
        throw new Error(
            'runInTenantJobContext requires a tenantId — a job with no single ' +
                'tenant wants runWithoutRls({ reason: "cross-tenant-sweep" }).'
        );
    }
    if (isKekBypassSource(job.source)) {
        throw new Error(
            `runInTenantJobContext refuses source '${job.source}': it is one of ` +
                `the tenant-less labels (${[...KEK_BYPASS_SOURCES].join(', ')}), which ` +
                `turn the per-tenant DEK OFF — encrypted reads would come back null ` +
                `and encrypted writes would be sealed under the global KEK. Pass the ` +
                `job's own name instead.`
        );
    }

    const p = options?.customPrisma || prisma;
    // Defaults DECLARED, not inherited (#3266). `{}` here meant Prisma's
    // 2000 ms `maxWait` at 1010 of 1018 call sites; a per-call override
    // still wins. See src/lib/db/concurrency-limits.ts for the derivation.
    const txOptions: { timeout?: number; maxWait?: number } = { ...TENANT_TX_OPTIONS };
    if (options?.timeout) txOptions.timeout = options.timeout;
    if (options?.maxWait) txOptions.maxWait = options.maxWait;

    const requestId = job.requestId ?? `job:${job.source}`;

    return runWithAuditContext(
        {
            tenantId: job.tenantId,
            actorUserId: job.actorUserId ?? undefined,
            requestId,
            source: job.source,
        },
        () =>
            p.$transaction(async (tx) => {
                await tx.$executeRaw`SET LOCAL ROLE app_user`;
                await tx.$executeRaw`SELECT set_config('app.tenant_id', ${job.tenantId}, true), set_config('app.request_id', ${requestId}, true)`;
                // RE-BOUND INSIDE THE TRANSACTION, because `tx` does not exist
                // until here. The outer binding carries the identifiers middleware
                // needs before the transaction opens; this adds the one thing that
                // can only come from inside it. Nesting SHADOWS rather than merges,
                // so every field is restated.
                return runWithAuditContext(
                    {
                        tenantId: job.tenantId,
                        actorUserId: job.actorUserId ?? undefined,
                        requestId,
                        source: job.source,
                        readPriorState: priorStateReaderFor(tx),
                        softDeleteWrite: softDeleteWriterFor(tx),
                    },
                    () => callback(tx),
                );
            }, txOptions)
    ) as Promise<T>;
}

/**
 * Executes a callback with the global Prisma Client, bypassing RLS.
 * Use this SAFELY and specifically for unauthenticated public routes
 * where tenant context cannot be established (e.g. share links).
 */
export async function runInGlobalContext<T>(
    callback: (db: PrismaTx) => Promise<T>,
    customPrisma?: PrismaClient
): Promise<T> {
    return callback(customPrisma || prisma);
}
