import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { env } from '@/env';
import { getAuditContext } from './audit-context';
import { redactSensitiveFields, extractChangedFields } from './audit-redact';
import { withSoftDeleteExtension } from './soft-delete';
import { withPiiEncryptionExtension } from './security/pii-middleware';
import { withEncryptionExtension } from './db/encryption-middleware';
import { encryptedColumnsOf } from './db/encrypted-columns';
import { personColumnsOf } from './security/person-columns';
import { maskActionConfig } from './automation/webhook-mask';
import { withRlsTripwireExtension } from './db/rls-middleware';
import { DB_POOL_MAX, DB_POOL_CONNECTION_TIMEOUT_MS } from './db/concurrency-limits';
import { logger as auditMiddlewareLogger } from '@/lib/observability/logger';
import { recordSlowQuery } from '@/lib/observability/metrics';

// Slow-query threshold. Typical Prisma p99 sits at 5-20ms; 50ms is the
// "this query is suspicious / worth a look" line, not a per-request SLO.
// Tune in one place. See docs/implementation-notes/2026-06-26-perf-baseline.md.
const SLOW_QUERY_THRESHOLD_MS = 50;

/**
 * Observers of every statement the client sends, for tests that hold a read
 * to a fixed number of queries whatever the data's volume (Infleqt Audit 4H,
 * decision 94). Kept on `globalThis` beside the cached client, so an observer
 * reaches whichever module instance built it. Empty in production, where the
 * fan-out below costs one iteration of an empty set per query.
 */
export type QueryObserver = (event: { query: string; durationMs: number }) => void;
const queryObservers: Set<QueryObserver> = ((
    globalThis as unknown as { inflectQueryObservers?: Set<QueryObserver> }
).inflectQueryObservers ??= new Set<QueryObserver>());

/** Adds an observer; returns the function that removes it. */
export function observeQueries(observer: QueryObserver): () => void {
    queryObservers.add(observer);
    return () => {
        queryObservers.delete(observer);
    };
}

/** Best-effort model-name parse from a SQL string, for the metric label. */
function parseModelFromSql(sql: string): string {
    const m = sql.match(/(?:FROM|INTO|UPDATE|JOIN)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i);
    return m?.[1] ?? 'unknown';
}

// ─── Write actions to intercept ───
const WRITE_ACTIONS = new Set([
    'create',
    'createMany',
    'update',
    'updateMany',
    'delete',
    'deleteMany',
    'upsert',
]);

// Actions that have before/after diff potential
const DIFF_ACTIONS = new Set(['update', 'upsert']);

// ─── Models to exclude from audit logging ───
const EXCLUDED_MODELS = new Set([
    'AuditLog', // Prevent infinite recursion
    // An API request's idempotency record (Islestone module A37b, its owner decision 681): hashes and an encrypted
    // answer, kept a day. The write it records has its own entries; a claim and a release beside each would drown them.
    'ApiIdempotentRequest',
    // A webhook's deliveries and their attempts (A37c, Islestone's decision 686): a log of its own, written several
    // times a delivery. The acts on a webhook are audited by name.
    'WebhookDelivery',
    'WebhookDeliveryAttempt',
    // An import's staged copy and its record of what each source thing became (A39a, Islestone's decision 742): written
    // by the hundred thousand. Every act on the import and every row it writes has its own entry.
    'ImportStagedEntity',
    'ImportedEntity',
    // A project's counter of item numbers: raised by one with every work item, in the item's own transaction. The item's
    // entries say who made it, when and as which number; one beside each for the counter said nothing more.
    'ProjectKeySequence',
    // A file being sent in pieces: working state, touched by every request for part addresses. The record the file becomes
    // has the entries every upload has.
    'StoredUpload',
    // A ZIP being unpacked, written at every file of it. The records it makes have the entries every upload has.
    'ArchiveImport',
    // How a client's file was mapped (Infleqt Audit 6a): an update would record the client's own headers and movement
    // types, and the trail goes on to the customer's SIEM. `AUDIT_DATASET_SEALED` says what was imported.
    'AuditDatasetMapping',
    // The balance of a client's accounts and the lists it covers (Infleqt Audit 7a): added and never changed. The
    // amounts are the client's; `INVENTORY_LEDGER_BALANCE_RECORDED` says who recorded one, for which audit, and
    // whether it agrees.
    'AuditInventoryLedgerBalance', 'AuditInventoryLedgerBalanceList',
    // The auditor's test counts (Infleqt Audit 7b): added and never changed. The automatic row would hold the client's
    // items, places and quantities, so each writes its own `INVENTORY_…` row with ids, codes and counts.
    'AuditInventoryCount', 'AuditInventoryCountPlace', 'AuditInventoryCountLine', 'AuditInventoryCountEntry',
    // What the auditor makes of them (7b-2), the same way.
    'AuditInventoryDecision', 'AuditInventorySignOff', 'AuditInventoryEvidence',
    // The calculations over a whole list and the items they list (7c), the same way.
    'AuditInventoryRun', 'AuditInventoryRunSource', 'AuditInventoryResult',
    // The cut-off tests and what the auditor read of each document (7e), the same way.
    'AuditInventoryCutoffTest', 'AuditInventoryCutoffCheck',
    // What an exception was raised as (7f): ids only; the finding or request writes its own row.
    'AuditInventoryExceptionLink',
    // The knowledge store's passages: cut from a record by the index job and made again at will, so an entry named no
    // person and no record ("batch"), once for every text indexed. What is done to the record, its purge among it, has
    // its own entries, and the purges remove the passages with raw SQL, which was never told here.
    'KnowledgeChunk',
    // What a person tells the assistant about themselves, what it remembers of them, and their saved chats: theirs alone, an owner's trail
    // included. That it is allowed at all is the owner's decision, and `ASSISTANT_SETTINGS_CHANGED` says so.
    'AssistantProfile',
    'AssistantChat',
    'AssistantChatTurn',
    'AssistantMemory',
]);

/**
 * Simple cuid-like ID generator for audit log entries.
 */

/**
 * Columns recorded in a reduced form, because the stored value may hold a
 * credential. A webhook rule's config is one: the row is sealed when it is
 * written (`webhook-destination.ts`), but the prior state of a rule stored
 * before that still carries its address and header values.
 */
const RECORDED_AS: Readonly<
    Record<string, Readonly<Record<string, (value: unknown, row: Record<string, unknown>) => unknown>>>
> = {
    AutomationRule: { actionConfigJson: (value, row) => maskActionConfig(row.actionType, value) },
};

/**
 * Build diff JSON for update/upsert operations.
 *
 * ═══ WHAT `changedFields` USED TO MEAN, AND WHY IT HAD TO CHANGE ═══
 *
 * It was `Object.keys(payload)` — the keys the CALLER SENT, never a
 * comparison. The paragraph this replaces was honest about choosing that and
 * gave three reasons for not reading the prior row: added latency, the row may
 * have moved on, and "for multi-tenant RLS contexts, a separate query might
 * fail". The third is the real one and it was right: a read issued from a
 * Prisma query extension has no client of its own, so it would have run on the
 * module-scope singleton — a different connection, outside the caller's
 * transaction, as the OWNING role, which bypasses RLS. Rows from other tenants
 * would have been written into this tenant's audit row as `before`.
 *
 * The cost of the old choice was a trail that says the same thing every time.
 * An HRIS upsert names ten columns unconditionally, so every audit row it wrote
 * claimed `department` and `jobTitle` changed for every employee on every run;
 * somebody asking when a person moved got a hit on every sync since the tenant
 * was onboarded. A trail that answers every question affirmatively is not a
 * weaker signal than none — it is a misleading one.
 *
 * ═══ WHAT MAKES THE READ SAFE NOW ═══
 *
 * `runInTenantContext` and its siblings bind a {@link PriorStateReader} into
 * the audit context from INSIDE the transaction, closing over `tx` — the one
 * client that is both in this transaction and under `SET LOCAL ROLE app_user`
 * with a transaction-scoped `app.tenant_id`. The extension reads through that
 * and nothing else. The first two objections stand and are answered in kind:
 * the read costs one round trip on update/upsert paths, and it is taken BEFORE
 * the write so "the row may have moved on" cannot apply within the transaction.
 *
 * ═══ AND WHEN THERE IS NO READER ═══
 *
 * Writes that do not run in a tenant transaction — a seed, `runWithoutRls`, a
 * job on the singleton — have no reader. Those fall back to payload keys AND
 * SAY SO on the row (`changedFieldsAreDiffed: false`). Falling back silently
 * would reintroduce the original defect wearing the fix's clothes, which is
 * the one outcome worth engineering against here.
 */
/**
 * EXPORTED FOR ITS TESTS, and the export is the smaller cost.
 *
 * The alternative is driving it through a real Prisma client extension with a
 * faked `query`, which pins the wiring rather than the comparison — and the
 * comparison is where every interesting case lives (a payload operator, a Date,
 * null against undefined, a value already equal to what is stored). A guard
 * that cannot reach those cases is the kind that stays green while the rule
 * rots.
 */
export function buildDiffJson(
    action: string,
    data: Record<string, unknown> | null | undefined,
    result: unknown,
    priorState?: Record<string, unknown> | null,
    model?: string,
): Record<string, unknown> | null {
    if (!DIFF_ACTIONS.has(action) || !data) return null;

    // ═══ EPIC B FIELDS ARE NAMED, NEVER COMPARED, NEVER RECORDED (#5292) ═══
    //
    // This extension is the INNERMOST layer, so `data` and `result` reach it as
    // CIPHERTEXT. `priorState` does not: `priorStateReaderFor(tx)` reads through
    // the fully extended client and `findFirst` is on the encryption extension's
    // decrypting list, so the prior row arrives DECRYPTED.
    //
    // Two consequences, both of which this removes:
    //
    //   - `before` recorded the old PLAINTEXT of `Risk.treatmentNotes`,
    //     `TaskComment.body`, `PolicyVersion.contentText` and the rest of the 53
    //     manifest models into `AuditLog.diffJson`, a column `encrypted-fields.ts`
    //     deliberately leaves unencrypted. That defeats Epic B's at-rest contract
    //     for every PRIOR value. `redactSensitiveFields` does not catch it — it
    //     redacts by NAME, and `description`/`body`/`notes` are not secret-shaped.
    //
    //   - comparing plaintext against ciphertext NEVER matches, so every encrypted
    //     field a payload named was reported as changed even when nothing changed.
    //     That is #2881's "fires on everything" defect, reintroduced for this subset.
    //
    // The honest report is the one `changedFieldsAreDiffed` already draws, per
    // field: this layer can see that the write NAMED these columns and cannot see
    // whether their values moved. So they go in `undiffableFields`, never in
    // `changedFields`, and their values go nowhere.
    //
    // The set is what the write path SEALS, not the manifest alone: a model the
    // manifest does not name (`Policy.description`) is sealed by field name.
    //
    // `model` is optional so the 4-argument call shape keeps its exact behaviour.
    const encrypted = encryptedColumnsOf(model);

    // `priorState === undefined` means no reader was available; `null` means
    // the reader ran and found no row. Only the first is a fallback — the
    // second is an upsert that inserted, where every payload key IS new.
    const diffed = priorState !== undefined && priorState !== null;
    const named = extractChangedFields(data);
    const undiffableFields = named.filter((f) => encrypted.has(f));
    const comparable = named.filter((f) => !encrypted.has(f));
    const changedFields = diffed
        ? comparable.filter((f) => !sameStoredValue(priorState[f], data[f]))
        : comparable;
    // A write that named ONLY encrypted columns still happened, and a trail that
    // says nothing about it is worse than one that says "these were written".
    if (changedFields.length === 0 && undiffableFields.length === 0) return null;

    // ═══ PERSON COLUMNS ARE NAMED, NEVER RECORDED (#5950) ═══
    //
    // A person's name, address or login (`PERSON_COLUMNS`) is compared like any
    // plaintext column, so it is reported in `changedFields` only when it moved;
    // but its value goes in neither `after` nor `before`. It is listed again in
    // `withheldFields` so a reader can tell "changed, value not recorded" from
    // "changed, value absent from the result". An audit row cannot be erased
    // and `detailsJson` streams to the tenant's SIEM, so a value written here is
    // one nobody can take back; the row's `entityId` names the record instead.
    const person = personColumnsOf(model);
    const withheldFields = changedFields.filter((f) => person.has(f));
    const recordedFields = changedFields.filter((f) => !person.has(f));

    // Build redacted "after" snapshot from result, limited to changed fields
    const afterRaw: Record<string, unknown> = {};
    for (const field of recordedFields) {
        if (result && typeof result === 'object' && field in result) {
            afterRaw[field] = recordedValue(model, field, result as Record<string, unknown>);
        }
    }

    const after = redactSensitiveFields(afterRaw);

    return {
        changedFields,
        ...(undiffableFields.length > 0 ? { undiffableFields } : {}),
        ...(withheldFields.length > 0 ? { withheldFields } : {}),
        after,
        // ON THE ROW, not inferred by a reader. Whether these fields were
        // COMPARED or merely NAMED is the difference between evidence and a
        // restatement of the request, and a consumer cannot tell them apart
        // from the field list alone.
        changedFieldsAreDiffed: diffed,
        ...(diffed ? { before: redactSensitiveFields(pick(priorState, recordedFields, model)) } : {}),
    };
}

/** Narrow a row to the fields a diff named. */
function pick(row: Record<string, unknown>, fields: readonly string[], model?: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) if (f in row) out[f] = recordedValue(model, f, row);
    return out;
}

/** A column's value as the trail may hold it ({@link RECORDED_AS}). */
function recordedValue(model: string | undefined, field: string, row: Record<string, unknown>): unknown {
    const reduce = model ? RECORDED_AS[model]?.[field] : undefined;
    return reduce ? reduce(row[field], row) : row[field];
}

/**
 * Is the stored value already what this payload would write?
 *
 * Deliberately conservative: anything it cannot confidently call EQUAL is
 * reported as changed. Under-reporting a change would hide it from the trail,
 * which is the failure this whole function exists to end; over-reporting one
 * costs a field name in a list.
 *
 * Prisma payload values are not always scalars. `{ set: v }` is unwrapped
 * because it is exactly an assignment; every other operator form
 * (`increment`, `connect`, `push`, …) is treated as a change without
 * inspection, since computing the result would mean reimplementing the
 * database.
 */
function sameStoredValue(prior: unknown, next: unknown): boolean {
    if (next !== null && typeof next === 'object' && !(next instanceof Date)) {
        const op = next as Record<string, unknown>;
        if ('set' in op && Object.keys(op).length === 1) return sameStoredValue(prior, op.set);
        return false;
    }
    if (prior instanceof Date && next instanceof Date) return prior.getTime() === next.getTime();
    if (prior instanceof Date || next instanceof Date) return false;
    // A BigInt column is read as a BigInt and may be written as a number.
    if (typeof prior === 'bigint' && typeof next === 'number') return Number.isInteger(next) && prior === BigInt(next);
    // STRICT, and the loose version was a bug worth recording. An earlier
    // draft had `if (prior == null && next == null) return true;`, which is
    // redundant for null-against-null — `===` already says so — and WRONG when
    // `prior` is `undefined`, meaning the row carried no such field. That is
    // "we do not know", and calling it equal hides a change, which is the one
    // direction this function is not allowed to err in. A mutation deleting
    // the line stayed green, which is how it was found.
    return prior === next;
}

/**
 * Audit-trail extension factory.
 *
 * Returns a Prisma 7 client extension that intercepts every WRITE
 * action ($allModels.create/update/upsert/delete/createMany/
 * updateMany/deleteMany) and writes a hash-chained AuditLog row
 * AFTER the operation completes. Best-effort — never breaks the
 * original write if audit logging itself fails.
 *
 * This was a `$use` middleware in Prisma 5; `$use` was removed in
 * Prisma 7. The new shape composes via `client.$extends({ query })`
 * with per-action handlers.
 *
 * Composition order MATTERS: this extension runs INSIDE soft-delete
 * + PII encryption + field-level encryption. Audit sees the final
 * transformed args (delete → update from soft-delete; encrypted
 * values from PII / field encryption) and logs them post-write.
 *
 * MUST only be wired in Node.js runtime (not Edge) — `appendAuditEntry`
 * pulls in heavy server deps. The wiring at module bottom guards
 * with `typeof EdgeRuntime === 'undefined'`.
 */
function buildAuditExtension() {
    // Per-action wrapper — same shape for create/update/upsert/delete/etc.
    // The Prisma 7 query extension API has separate handlers for each
    // operation; we factor the common audit logic into one function.
    const handle = async ({
        model,
        operation,
        args,
        query,
    }: {
        model: string;
        operation: string;
        args: Record<string, unknown>;
        query: (a: typeof args) => Promise<unknown>;
    }) => {
        // Fast-path non-write operations and excluded models. Reads
        // don't need audit; AuditLog itself must skip to avoid an
        // infinite write loop.
        if (!WRITE_ACTIONS.has(operation)) {
            return query(args);
        }
        if (EXCLUDED_MODELS.has(model)) {
            return query(args);
        }

        // ⚠️ Capture audit context BEFORE running the query —
        // Prisma's underlying execution may detach from the AsyncLocalStorage
        // chain.
        const ctx = getAuditContext();
        const tenantId = ctx?.tenantId;
        if (!tenantId) {
            return query(args);
        }

        const actorUserId = ctx?.actorUserId || null;
        const requestId = ctx?.requestId || null;
        const source = ctx?.source || 'api';

        // For upsert, the update payload is in args.update, not args.data.
        // `args` is typed as `object` by the Prisma query-extension API —
        // casting to a narrowed record shape is the correct probe pattern.
        const argsRecord = args as Record<string, unknown>;
        const updateData =
            operation === 'upsert'
                ? (argsRecord.update as Record<string, unknown> | null | undefined) ?? null
                : (argsRecord.data as Record<string, unknown> | null | undefined) ?? null;

        // ═══ THE PRIOR ROW, READ BEFORE THE WRITE ═══
        //
        // Taken here and not after, because after is too late: the row this
        // statement is about to replace exists only until `query` runs.
        //
        // Through the context's reader and nothing else — see
        // {@link PriorStateReader}. Absent outside a tenant transaction, in
        // which case `priorState` stays `undefined` and the diff below
        // degrades to payload keys and says so.
        //
        // Only for `update` / `upsert`, and only with a `where`. `updateMany`
        // and `deleteMany` touch an unbounded set, so a per-row before-image
        // is unbounded work on the write path; they keep the behaviour they
        // have. `create` has no prior row by definition.
        let priorState: Record<string, unknown> | null | undefined;
        if (DIFF_ACTIONS.has(operation) && ctx?.readPriorState && argsRecord.where) {
            priorState = await ctx.readPriorState(model, argsRecord.where);
        }

        // Execute the original operation first — never block it
        const result = await query(args);

        // Best-effort audit logging — never throw
        try {
            const action = operation.toUpperCase();

            // Extract record ID(s) from the result
            let entityId = 'unknown';
            let recordIds: { count: number } | null = null;

            if (
                operation === 'create' ||
                operation === 'update' ||
                operation === 'upsert' ||
                operation === 'delete'
            ) {
                entityId = (result as { id?: string } | null)?.id || 'unknown';
            } else if (operation === 'createMany') {
                entityId = 'batch';
                recordIds = { count: (result as { count?: number } | null)?.count ?? 0 };
            } else if (operation === 'updateMany' || operation === 'deleteMany') {
                entityId = 'batch';
                recordIds = { count: (result as { count?: number } | null)?.count ?? 0 };
            }

            const metadataJson: Record<string, unknown> = { source };
            const argsWhere = argsRecord.where as Record<string, unknown> | null | undefined;
            if (
                argsWhere &&
                (operation === 'updateMany' || operation === 'deleteMany')
            ) {
                metadataJson.filterKeys = Object.keys(argsWhere);
            }

            const diffJson = buildDiffJson(operation, updateData, result, priorState, model);

            const detailsJson: Record<string, unknown> = {
                category: 'entity_lifecycle',
                entityName: model,
                operation: action.toLowerCase(),
            };
            if (diffJson) {
                detailsJson.changedFields = diffJson.changedFields;
                if (diffJson.withheldFields) detailsJson.withheldFields = diffJson.withheldFields;
                detailsJson.after = diffJson.after;
            }
            detailsJson.summary = `${action} ${model}${entityId !== 'unknown' ? ` ${entityId}` : ''}`;

            // Loaded late, because the writer imports this module. By `import()`, never `require()`:
            // the production build loads `pg` and OpenTelemetry as ES modules, which makes both modules
            // asynchronous there, and `require()` then hands over a promise without the function.
            const { appendAuditEntry } = await import('./audit/audit-writer');
            await appendAuditEntry({
                tenantId,
                userId: actorUserId,
                actorType: 'SYSTEM',
                entity: model,
                entityId,
                action,
                details: null,
                requestId,
                recordIds,
                metadataJson,
                diffJson,
                detailsJson,
            });
        } catch (auditError) {
            // What was asked for has been written and stands. That its audit row is missing is
            // said in every deployment, because nothing else would tell of it.
            if (env.NODE_ENV !== 'test') {
                auditMiddlewareLogger.error('Failed to write audit log', {
                    component: 'audit-middleware',
                    error:
                        auditError instanceof Error
                            ? auditError.message
                            : String(auditError),
                });
            }
        }

        return result;
    };

    return {
        name: 'audit-middleware',
        query: {
            $allModels: {
                async create({ model, operation, args, query }: { model: string; operation: string; args: Record<string, unknown>; query: (a: typeof args) => Promise<unknown> }) {
                    return handle({ model, operation, args, query });
                },
                async createMany({ model, operation, args, query }: { model: string; operation: string; args: Record<string, unknown>; query: (a: typeof args) => Promise<unknown> }) {
                    return handle({ model, operation, args, query });
                },
                async update({ model, operation, args, query }: { model: string; operation: string; args: Record<string, unknown>; query: (a: typeof args) => Promise<unknown> }) {
                    return handle({ model, operation, args, query });
                },
                async updateMany({ model, operation, args, query }: { model: string; operation: string; args: Record<string, unknown>; query: (a: typeof args) => Promise<unknown> }) {
                    return handle({ model, operation, args, query });
                },
                async upsert({ model, operation, args, query }: { model: string; operation: string; args: Record<string, unknown>; query: (a: typeof args) => Promise<unknown> }) {
                    return handle({ model, operation, args, query });
                },
                async delete({ model, operation, args, query }: { model: string; operation: string; args: Record<string, unknown>; query: (a: typeof args) => Promise<unknown> }) {
                    return handle({ model, operation, args, query });
                },
                async deleteMany({ model, operation, args, query }: { model: string; operation: string; args: Record<string, unknown>; query: (a: typeof args) => Promise<unknown> }) {
                    return handle({ model, operation, args, query });
                },
            },
        },
    } as const;
}

// ─── Singleton ───
//
// Prisma 7 — `PrismaClient` requires an adapter for connections.
// The runtime adapter is `@prisma/adapter-pg` which speaks to
// Postgres directly. CLI tooling (prisma migrate / generate /
// studio) reads the URL via `prisma.config.ts` at the repo root.
//
// Middleware moved from `prisma.$use(...)` (removed in Prisma 7) to
// `client.$extends({ query: { ... } })`. Composition order is
// preserved from the v5 layout — `$extends` chains apply in
// reverse-call order: the LAST `.$extends(...)` is the OUTERMOST
// wrapper (intercepts caller first). To match the v5 order
// (PII outermost → soft-delete → audit innermost), the chain is:
//
//     baseClient
//       .$extends(audit)        // innermost — closest to DB
//       .$extends(softDelete)   // middle — delete → update transform
//       .$extends(piiEncryption) // outermost — first to see args
//
// The Epic A.1 RLS tripwire and Epic B field-level encryption work
// on per-transaction clients inside `runInTenantContext` (in
// `src/lib/db/rls-middleware.ts` + `src/lib/db/encryption-middleware.ts`)
// — they re-extend the inner transactional client, NOT this
// singleton.

type ExtendedClient = ReturnType<typeof buildClient>;

function buildClient(url: string = env.DATABASE_URL ?? ''): PrismaClient {
    // `??  ''` is load-bearing for build-time analysis. Next 16's
    // "Collecting page data" phase imports every route module to
    // discover route metadata, which transitively loads this module.
    // In that environment `SKIP_ENV_VALIDATION=1` is set but
    // `DATABASE_URL` is often unset — passing `undefined` to
    // `PrismaPg`'s `connectionString` throws ("p is not a function"
    // in the minified chunk) and the whole route fails to collect.
    // Falling back to an empty string lets module load succeed; the
    // first real query will surface the missing-URL error at request
    // time, not module-import time.
    //
    // The two pool limits below are DECLARED, not inherited (#2653).
    // `PrismaPg`'s first argument is a full `pg.PoolConfig`, so this is
    // the one call site where the product's connection ceiling is
    // settable. Derivations live in `db/concurrency-limits.ts`; the
    // short form:
    //   • `max`  — was node-postgres's default 10 (measured). 25 is the
    //     design point (k6 smoke, 25 VUs) and also PgBouncer's
    //     `DEFAULT_POOL_SIZE`, so a larger pool would only move the
    //     queue downstream where we cannot see it.
    //   • `connectionTimeoutMillis` — was `undefined`, i.e. wait
    //     forever (measured). Finite so pool exhaustion surfaces as an
    //     error instead of a hung request, and >= the largest per-call
    //     `maxWait` (10_000) so it does not silently preempt it.
    // NOTE: `connectionString` is untouched — the `?? ''` fallback
    // above is still what keeps "Collecting page data" working.
    const adapter = new PrismaPg({
        connectionString: url,
        max: DB_POOL_MAX,
        connectionTimeoutMillis: DB_POOL_CONNECTION_TIMEOUT_MS,
    });
    const client = new PrismaClient({
        adapter,
        // Emit query events so the slow-query listener below can observe
        // duration. `emit: 'event'` keeps queries OFF stdout (no log spam)
        // — only the >50ms ones are logged, by us.
        log: [{ level: 'query', emit: 'event' }],
    });

    // Slow-query observability: a local operational log and a model-labelled
    // counter for Grafana. The statement is named, its values never are: a
    // bound parameter is what a customer typed, and so is a literal somebody
    // wrote into raw SQL. Their size stays, because a large one is often why.
    client.$on('query', (e) => {
        for (const observe of queryObservers) observe({ query: e.query, durationMs: e.duration });
        if (e.duration > SLOW_QUERY_THRESHOLD_MS) {
            auditMiddlewareLogger.warn('slow query', {
                component: 'prisma',
                query: e.query.replace(/'(?:[^']|'')*'/g, "'?'").slice(0, 500),
                paramsLength: e.params.length,
                durationMs: e.duration,
            });
            recordSlowQuery(parseModelFromSql(e.query));
        }
    });

    return client;
}

function buildExtended(url: string = env.DATABASE_URL ?? '') {
    const base = buildClient(url);
    if (typeof EdgeRuntime !== 'undefined') {
        // Edge Runtime — extensions either don't bundle or import
        // server-only deps (audit-writer pulls in node:crypto). Ship
        // the bare client; reads/writes won't have audit/PII logic
        // but Edge code paths don't perform writes that need them.
        return base as unknown as ReturnType<typeof base.$extends>;
    }
    // `withRlsTripwireExtension` is now imported statically at the
    // top of this file. The "circular import" comment that lived
    // here previously was only theoretical — `rls-middleware.ts`
    // only references `@/lib/prisma` from inside a function body
    // (`getPrismaClient()` for `runWithoutRls`), so there is no
    // module-init cycle. Turbopack's production bundle didn't
    // resolve the dynamic `require('./db/rls-middleware')` correctly
    // during Next 16's "Collecting page data" phase ("p is not a
    // function") which made the static form load-bearing.
    //
    // Composition order — the tripwire is observation-only so its
    // position in the chain is irrelevant; placing it outermost
    // makes the logged model/action match the caller's intent
    // before soft-delete / PII rewrite.
    // Composition note: Epic B field-level encryption sits between
    // soft-delete (which rewrites delete → update) and PII (GAP-21,
    // which encrypts User email/name). Inner-to-outer:
    //   audit → soft-delete → field-encryption → PII → RLS-tripwire
    // Field-encryption needs to see the post-soft-delete write args
    // (so encrypt happens on the rewritten update payload) but BEFORE
    // PII rewrites where-clauses, since the two cover disjoint
    // models. The Prisma 7 migration introduced field-encryption as a
    // separate `withEncryptionExtension` but never wired it back into
    // the chain — restoring it here restores Epic B's at-rest
    // contract.
    return withRlsTripwireExtension(
        withPiiEncryptionExtension(
            withEncryptionExtension(
                withSoftDeleteExtension(
                    base.$extends(buildAuditExtension()),
                ),
            ),
        ),
    );
}

const globalForPrisma = globalThis as unknown as {
    prisma?: ExtendedClient;
    prismaRead?: ExtendedClient;
};

export const prisma = (globalForPrisma.prisma ?? buildExtended()) as ExtendedClient;

if (env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

// ─── Read-replica client (Epic: read-replica routing) ───
//
// A SECOND extended client pointed at DATABASE_READ_URL (the replica,
// via its own PgBouncer). It carries the SAME extension chain as the
// primary — crucially the field-encryption + PII extensions, so reads
// of encrypted columns DECRYPT correctly, and soft-delete, so
// `deletedAt` filtering still applies. The audit extension only acts on
// writes, so it's inert here.
//
// Reads are NOT auto-routed: callers OPT IN via `runInTenantReadContext`
// (which opens its RLS transaction on this client). Routing is a
// deliberate, reviewable choice at the usecase boundary — NEVER for
// read-after-write or auth/billing paths. See docs/database-routing.md.
//
// When DATABASE_READ_URL is unset, `prismaRead === prisma` — single-DB
// mode, and `runInTenantReadContext` transparently uses the primary.
// This makes unsetting DATABASE_READ_URL the safe rollback for a
// replica incident.
//
// Edge runtime never sees a replica URL (DB access is Node-only), so the
// guard naturally falls back to `prisma`.
export const prismaRead = (
    env.DATABASE_READ_URL && typeof EdgeRuntime === 'undefined'
        ? (globalForPrisma.prismaRead ?? buildExtended(env.DATABASE_READ_URL))
        : prisma
) as ExtendedClient;

if (env.NODE_ENV !== 'production' && env.DATABASE_READ_URL) {
    globalForPrisma.prismaRead = prismaRead;
}

// Diagnostic — log once per process that the extended client is
// constructed. Pairs with the per-invocation logging inside
// pii-middleware.ts to distinguish:
//   • both seen           → extension works
//   • constructed, no inv. → adapter is on a different prisma instance
//   • no constructed log  → Edge Runtime path skipped extension wiring
if (typeof EdgeRuntime === 'undefined') {
    auditMiddlewareLogger.info('pii.middleware_registered', {
        component: 'pii-middleware',
        runtime: 'node',
        nodeEnv: env.NODE_ENV,
    });
}

/**
 * Explicit global export for admin operations / scripts that need
 * to bypass RLS by running without a tenant context.
 */
export function getPrisma() {
    return prisma;
}

export { withTenantDb } from './db-context';

export default prisma;
