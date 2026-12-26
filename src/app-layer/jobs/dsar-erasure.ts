/**
 * DSAR erasure cascade (GDPR Art. 17 right-to-erasure).
 *
 * STAGE 3 — `eraseUser` EXECUTES. It is still NOT registered in
 * register-schedules / executor-registry and nothing in `src/` calls it, so
 * no scheduler and no route can reach it. Its one entry point is the
 * operator command `scripts/dsar-erase.ts` (#5802, owner decision
 * 2026-11-25): operator-only, with no HTTP route.
 *
 * THE TWO GATES ON `AuditLog`, AND WHICH ONE THIS DEPENDS ON. There are two,
 * and only one was ever loosened:
 *
 *   privilege — WHO may attempt the write. `app_user` still has UPDATE and
 *     DELETE on the audit table REVOKED outright (migration
 *     20260324010000_audit_log_immutable_trigger), and 20260917130000
 *     deliberately did NOT grant it back. Every tenant-path context
 *     (`withTenantDb`, `runInTenantContext`, `runInTenantJobContext`) does
 *     `SET LOCAL ROLE app_user`, so erasure run from any of them fails on
 *     privilege before the trigger is ever consulted.
 *   trigger — WHICH write is acceptable. `audit_log_immutable_guard()`
 *     permits exactly one shape (20260917130000): `OLD."userId" IS NOT NULL`,
 *     `NEW."userId" IS NULL`, and `to_jsonb(NEW) - 'userId' =
 *     to_jsonb(OLD) - 'userId'`. DELETE stays unconditionally refused.
 *
 * So the default path below runs through `runInGlobalContext`, which never
 * drops to `app_user`. Granting UPDATE back to `app_user` would widen the
 * permitted write to every tenant request in the product and is NOT how this
 * is to be made to work.
 *
 * @module app-layer/jobs/dsar-erasure
 */
import { DSAR_COOLING_OFF_HOURS } from '@/lib/dsar';
import { appendAuditEntryWithin } from '@/lib/audit/audit-writer';
import { computeEntryHash, toCanonicalTimestamp } from '@/lib/audit/canonical-hash';
import {
    ERASURE_EXECUTED_ACTION,
    ERASURE_RECORD_ENTITY,
    ERASURE_RECORD_ENTITY_ID,
    buildErasureRecordDetails,
} from '@/lib/audit/erasure-record';
import type { ErasureRecordRow } from '@/lib/audit/erasure-record';
import { failureCode } from '@/lib/errors/failure-code';
import { ConflictError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { readErasureWorkspaces } from './dsar-erasure-workspaces';
import {
    ErasureRequestRefusedError,
    decideErasureRequest,
    fulfilErasureRequestWithin,
    readErasureRequest,
} from './dsar-erasure-request';
import type { ErasureRequestWriteDb } from './dsar-erasure-request';
import { AgentMemoryRepository } from '../repositories/AgentMemoryRepository';
import type { AgentMemoryErasureDb } from '../repositories/AgentMemoryRepository';
import { restrictEmploymentRecordsOf } from '@/lib/modules/erp/erasure';
import type { EmploymentErasureDb } from '@/lib/modules/erp/erasure';
import { recordAgentMemoryPurge } from '@/lib/observability/integration-metrics';

/** Hours that must elapse after VERIFIED before erasure may fire. */
export const COOLING_OFF_HOURS = DSAR_COOLING_OFF_HOURS;

/**
 * The 24h cooling-off guard: erasure may only proceed once this window
 * has elapsed since the request reached VERIFIED, giving the user time to
 * cancel an irreversible deletion. Pure + unit-testable.
 */
export function coolingOffElapsed(verifiedAt: Date, now: Date = new Date()): boolean {
    return now.getTime() - verifiedAt.getTime() >= COOLING_OFF_HOURS * 3_600_000;
}

// ─────────────────────────────────────────────────────────────────────────
//  ERASURE — the irreversible path
// ─────────────────────────────────────────────────────────────────────────

/**
 * The slice of a Prisma client erasure needs. Narrow so a test can supply a
 * fake, and so the set of tables this function can possibly reach is readable
 * in one screen rather than inferred from a whole client.
 *
 * `$transaction` is REQUIRED, not optional, and an already-open transaction
 * is therefore not an acceptable argument: atomicity is the safety property
 * (see `eraseUserWithin`), and a seam that silently degrades to non-atomic
 * when handed a `PrismaTx` would lose it without saying so.
 */
export interface ErasureDb {
    $transaction<T>(fn: (tx: ErasureDb) => Promise<T>): Promise<T>;
    /**
     * Raw access, required because the ERASURE_EXECUTED record goes through
     * `appendAuditEntryWithin` — the ONLY sanctioned writer of an `AuditLog`
     * row, and it issues raw SQL (advisory lock, chain-tip read, INSERT).
     * Nothing in THIS file writes raw SQL; these exist to hand the open
     * transaction to that writer.
     */
    $executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number>;
    $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T>;
    user: {
        findUnique(args: { where: { id: string } }): Promise<{ id: string } | null>;
        delete(args: { where: { id: string } }): Promise<unknown>;
    };
    auditLog: {
        findMany(args: { where: { userId: string } }): Promise<ErasureAuditRow[]>;
        updateMany(args: {
            where: { userId: string };
            data: { userId: null };
        }): Promise<{ count: number }>;
    };
    /**
     * The DSAR register (#5940): the subject's requests lose the columns that
     * could name them, and the request being fulfilled is completed. Written
     * only by `fulfilErasureRequestWithin`.
     */
    dataSubjectRequest: ErasureRequestWriteDb['dataSubjectRequest'];
    /**
     * Agent memories linked to the subject (agent memory, Step 8, D-MEM-10):
     * deleted in this transaction, in every tenant, through
     * `AgentMemoryRepository.deleteNamingPerson`, the table's one write seam.
     */
    agentMemory: AgentMemoryErasureDb['agentMemory'];
    /**
     * ERP's employment records held for the subject's account (Inflect
     * Business P22): RESTRICTED and unlinked, never deleted, because payroll
     * records are kept by law. Written by `restrictEmploymentRecordsOf`.
     */
    erpEmployment: EmploymentErasureDb['erpEmployment'];
    /** Those records' steps on the task engine, narrowed with them. */
    task: EmploymentErasureDb['task'];
}

/**
 * The `AuditLog` columns the erasure record has to reason about — exactly the
 * ten hashed fields (`HASH_FIELDS`) plus `id` and the stored `entryHash` the
 * pre-erasure control compares against. Read through the delegate rather than
 * raw SQL so the DB-free probe can serve it.
 */
export interface ErasureAuditRow {
    id: string;
    tenantId: string;
    userId: string | null;
    actorType: string;
    entity: string;
    entityId: string;
    action: string;
    detailsJson: unknown;
    previousHash: string | null;
    entryHash: string | null;
    version: number;
    createdAt: Date | string;
}

/** What an erasure did. No PII — this is the compliance evidence. */
export interface ErasureReceipt {
    userId: string;
    /** AuditLog rows whose `userId` went from the subject to NULL. */
    auditRowsPseudonymized: number;
    /** Literally zero, and a field rather than a comment so a caller can assert it. */
    auditRowsDeleted: 0;
    /** The subject's own `User` row, hard-deleted. */
    userDeleted: true;
    /**
     * The `AuditLog.id` of each `ERASURE_EXECUTED` entry written — one per
     * tenant whose chain this erasure touched (#2682). Empty means the
     * erasure pseudonymized nothing, which is the only case where writing no
     * record is correct.
     */
    erasureRecordIds: string[];
    /**
     * Pseudonymized rows the records granted a chain tolerance to. Reported
     * because it can legitimately be LOWER than `auditRowsPseudonymized`: a
     * row whose stored hash did not recompute BEFORE the erasure gets no
     * tolerance (see `recordErasure`), so it keeps reporting broken — an
     * already-broken chain must not be laundered by an erasure.
     */
    auditRowsTolerated: number;
    /**
     * The DSAR register request this erasure completed (IN_PROGRESS →
     * COMPLETED, #5940), or null when it was run without one.
     */
    requestCompleted: string | null;
    /**
     * The subject's register requests whose `fulfilmentNotes` and `exportUrl`
     * were cleared. Their `userId` goes to NULL at the delete (FK SET NULL).
     */
    registerRequestsCleared: number;
    /**
     * Agent memories linked to the subject (`subjectUserId`), deleted in every
     * tenant in this transaction (agent memory, Step 8). A count only.
     */
    agentMemoriesDeleted: number;
    /**
     * ERP employments restricted and unlinked from the subject's account
     * (Inflect Business P22). Kept, because the law keeps payroll records;
     * readable afterwards only with `erp.payroll_view`. A count only.
     */
    employmentRecordsRestricted: number;
}

/**
 * The erasure was refused BEFORE anything was written, because the plan found
 * references that refuse the hard delete (#5595). Nothing was pseudonymized,
 * no erasure record was appended, and the subject still exists.
 *
 * A `ConflictError` (409): the request is well-formed and the subject exists,
 * but the state of other records forbids it. `blockers` carries each
 * reference with its `reason`, so a caller can tell a row it may resolve
 * (`RESTRICT_REFERENCE`) from a record the product keeps naming this person
 * (`IMMUTABLE_AUDIT_TRAIL`, `STAMPED_DECISION_ACTOR`).
 */
export class ErasureBlockedError extends ConflictError {
    readonly userId: string;
    readonly blockers: readonly ErasureReference[];

    constructor(userId: string, blockers: readonly ErasureReference[]) {
        const named = blockers
            .map((b) => `${b.table}.${b.column} (${b.rows} row(s), ${b.reason ?? 'RESTRICT_REFERENCE'})`)
            .join(', ');
        super(
            `dsar-erasure: refusing to erase ${JSON.stringify(userId)}: ${blockers.length} reference(s) `
                + `refuse the hard delete — ${named}. Nothing was written.`,
            { userId, blockers },
        );
        this.name = 'ErasureBlockedError';
        this.userId = userId;
        this.blockers = blockers;
    }
}

/**
 * Prisma error codes for "a reference refuses this delete".
 *
 * P2003 is the FK-constraint failure Postgres raises for ON DELETE RESTRICT /
 * NO ACTION; P2014 is Prisma's own required-relation refusal. Both mean the
 * same thing to an operator — something still points at this subject — and
 * both are recognised here so the message can say so, rather than surfacing
 * "Foreign key constraint violated on the (not available)" from a function
 * whose whole job was to delete a user.
 */
const REFERENCE_REFUSAL_CODES = new Set(['P2003', 'P2014']);

function isReferenceRefusal(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && REFERENCE_REFUSAL_CODES.has(code);
}

/**
 * Erase `userId`. GDPR Art. 17.
 *
 * ── THE INVARIANT: PSEUDONYMIZATION, NOT DELETION ──────────────────
 *
 * The audit trail SURVIVES this. Every `AuditLog` row referencing the subject
 * keeps existing, keeps every column it had — `entryHash` and `previousHash`
 * included, because those are the hash chain and rewriting one forges history
 * — and loses exactly one thing: the link to the subject. `userId` ends NULL.
 * The RECORD OF THE ACTION is retained (Art. 17(3)(b): the trail is itself a
 * compliance obligation); the IDENTITY OF THE ACTOR is not. Nothing here
 * deletes an audit row, and the database refuses one unconditionally even if
 * something tried.
 *
 * Everything else the subject's `User` row owns goes with it by FK cascade —
 * the database's own `ON DELETE CASCADE` declarations are the enumeration.
 * This function deliberately keeps no second list of child tables to delete
 * by hand: an un-extended list is how a table added next quarter quietly
 * survives an erasure, and the catalog already knows the answer (that is what
 * `planErasure` below reads). Authored content (`ON DELETE SET NULL`) is
 * retained with its attribution anonymized, per docs/dsar.md.
 *
 * ── WHAT THIS FUNCTION DOES NOT DO, ON PURPOSE ─────────────────────
 *
 * THE REQUEST, WHEN ONE IS NAMED (#5940). With `options.request`, it re-reads
 * that DSAR register row inside its own transaction and refuses
 * (`ErasureRequestRefusedError`, nothing written) unless the row is this
 * subject's ERASURE request, IN_PROGRESS, past its cooling-off, stamped by a
 * preflight within `ERASURE_PREFLIGHT_VALID_HOURS`, and clear of
 * `evaluateDsarRejection` (`dsar-erasure-request.ts`). Then, before the
 * delete, it completes that request and clears `fulfilmentNotes` and
 * `exportUrl` on every request of the subject; the FK's SET NULL unlinks
 * them at the delete. The operator command always names one. Without one —
 * the tests, the probe — the cooling-off is the caller's: this function then
 * has no `verifiedAt` to check, and a gate that is off whenever the caller
 * omits the timestamp is worse than an absent one. The register columns are
 * cleared either way.
 *
 * IT CHECKS THE SESSION'S ROLE ONLY THROUGH `planErasure` (#5595), which it
 * runs first and which refuses a view RLS has narrowed. That refusal is about
 * the READ — a narrowed plan would miss blockers. The write side has its own
 * loud enforcement anyway: `app_user` has UPDATE on "AuditLog" revoked.
 *
 * ── IT REFUSES UP FRONT WHEN THE PLAN HAS BLOCKERS (#5595) ─────────
 *
 * Before writing anything it runs `planErasure` on the same transaction and
 * throws `ErasureBlockedError` if any reference would refuse the hard delete
 * — in particular the immutable `OrgAuditLog` and the stamped decisions in
 * `IMMUTABLE_USER_REFERENCES` (owner decision 2026-11-14: refuse up front,
 * leave the audit chain untouched). Nothing is pseudonymized, no erasure
 * record is appended.
 *
 * IT DOES NOT DECIDE WHETHER THE ERASURE IS ALLOWED. `evaluateDsarRejection`
 * (`src/lib/dsar.ts`) owns LAST_OWNER / OUTSTANDING_BALANCE / LEGAL_HOLD.
 *
 * ── ATOMIC, AND THAT IS THE SAFETY PROPERTY ────────────────────────
 *
 * The pseudonymization and the hard delete are ONE transaction. Several
 * `User`-referencing FKs are `ON DELETE RESTRICT`, so the delete genuinely
 * can be refused. The up-front plan catches the ordinary case before any
 * write; a blocking row committed after that read is still refused by the
 * FK at the delete. If it is, the pseudonymization must go back too — because it cannot be undone
 * afterwards: the trigger permits `userId` value -> NULL and nothing else, so
 * a half-run erasure would leave the trail permanently de-attributed for a
 * user who still exists, with no statement that could restore it. All or
 * nothing.
 *
 * @param options.db A FULL client (not a `PrismaTx`). Omit it and the
 *   erasure runs via `runInGlobalContext` — the RLS-free, never-`app_user`
 *   context the `AuditLog` privilege gate requires.
 */
export async function eraseUser(
    userId: string,
    options: {
        db?: ErasureDb;
        afterCommit?: ErasureAfterCommit;
        /** The DSAR register request this erasure fulfils (#5940). */
        request?: { id: string; now?: Date };
    } = {},
): Promise<ErasureReceipt> {
    if (!userId) {
        throw new Error('dsar-erasure: refusing to erase without a subject id.');
    }
    const request = options.request ? { id: options.request.id, now: options.request.now ?? new Date() } : null;
    let erased: { receipt: ErasureReceipt; tenantIds: string[] };
    if (options.db) {
        erased = await eraseUserWithin(options.db, userId, request);
    } else {
        // Imported lazily so that merely importing this module does not build the
        // Prisma client: `coolingOffElapsed` and `planErasure` are both usable
        // without one, and their tests should not pay for a client they never use.
        const { runInGlobalContext } = await import('@/lib/db-context');
        erased = await runInGlobalContext((db) => eraseUserWithin(db as unknown as ErasureDb, userId, request));
    }

    recordAgentMemoryPurge({ basis: 'erased', count: erased.receipt.agentMemoriesDeleted });

    // ── AFTER THE TRANSACTION HAS COMMITTED (Step 5c, #4166) ───────────
    //
    // Kept Managed Agents sessions in the customer's own Anthropic workspace
    // may hold anything the person said to an agent, and Inflect cannot read a
    // transcript to find them in it, so every KEPT session in every tenant
    // where they held a membership is deleted (owner decisions 4 and 7 of
    // docs/claude-managed-agents-design.md). Never inside the transaction: a
    // provider call cannot be rolled back, and an erasure must not wait on
    // one. Never failing the erasure, which has already happened: what is
    // left is an OPEN record the data-lifecycle job retries.
    await (options.afterCommit ?? deleteKeptManagedAgentsSessions)(erased.tenantIds);
    // Files the subject was still sending, and archives still being unpacked for them. The delete left their rows without a
    // sender, and those rows are all that names the bytes at the store. Only on
    // the product's own client: an injected one is not where those rows are.
    if (!options.db) await removeUnfinishedUploads();
    return erased.receipt;
}

/** Never throws, and neither step waits on the other: what the store does not let go of keeps its row, and the daily sweep tries again. */
async function removeUnfinishedUploads(): Promise<void> {
    const steps = {
        uploads: async () => (await import('@/app-layer/services/stored-upload-sweep')).removeUploadsWithoutSender(),
        archives: async () => (await import('@/app-layer/services/archive-import-sweep')).removeImportsWithoutStarter(),
    };
    for (const [what, step] of Object.entries(steps)) {
        try {
            await step();
        } catch (err) {
            logger.warn('The unfinished uploads of an erased person wait for the daily sweep', {
                component: 'dsar-erasure', what, code: failureCode(err),
            });
        }
    }
}

/**
 * What runs after an erasure commits, given the tenants where the subject
 * held a membership (`readErasureWorkspaces`, #5802). Never throws. A parameter so a test can observe it; the
 * default is the one production uses.
 */
export type ErasureAfterCommit = (tenantIds: readonly string[]) => Promise<void>;

async function deleteKeptManagedAgentsSessions(tenantIds: readonly string[]): Promise<void> {
    await deleteKeptManagedAgentsSessionsAfterErasure(tenantIds);
}

/** One clean-up record the after-commit step opened: ids and a status, nobody's name. */
export interface ErasureCleanupOutcome {
    tenantId: string;
    connectionId: string;
    status: string;
    reason: string | null;
}

/**
 * The default after-commit step, returning what it opened so the operator
 * command (`scripts/dsar-erase.ts`) can report it. Never throws.
 */
export async function deleteKeptManagedAgentsSessionsAfterErasure(
    tenantIds: readonly string[],
): Promise<ErasureCleanupOutcome[]> {
    if (tenantIds.length === 0) return [];
    try {
        const { openDsarErasureCleanups } = await import('@/app-layer/usecases/managed-agents-cleanup');
        return await openDsarErasureCleanups(tenantIds);
    } catch {
        // `openDsarErasureCleanups` logs and meters its own failures; this
        // catches only a failure to load it, which must not undo nothing.
        return [];
    }
}

/**
 * Write one `ERASURE_EXECUTED` entry per affected tenant, inside `tx`.
 *
 * ── WHY THIS EXISTS (#2682) ────────────────────────────────────────
 *
 * `actorUserId` is a hashed field, so nulling `userId` makes every chain
 * verifier's RECOMPUTED hash disagree with the stored one — and a lawful
 * erasure then produced the exact signature the product uses to prove
 * tampering. The owner decision (2026-09-20) is to record the erasure IN the
 * chain and teach the verifiers to consult it.
 *
 * ── WHAT IS RECORDED, AND WHAT DELIBERATELY IS NOT ─────────────────
 *
 * For each row: its `id`, and `postErasureHash` — the hash that row will
 * recompute to once `userId` is NULL. NOT the subject's id, NOT their old
 * `userId`, NOT anything derived from it: `postErasureHash` is computed with
 * `actorUserId: null`, so it is a function of the POST-erasure row alone and
 * carries no information that could re-identify anybody. Writing the subject
 * id into the entry that records their erasure would undo the erasure.
 *
 * ── THE PRE-ERASURE CONTROL, WHICH IS TWO CHECKS AT ONCE ───────────
 *
 * Before recording a tolerance for a row, this recomputes that row's hash
 * WITH the subject still attached and requires it to equal the stored
 * `entryHash`. That single comparison does two jobs:
 *
 *   1. SECURITY. A row whose hash already failed to recompute is already
 *      broken — by tampering, or by a bug. Recording a tolerance for it would
 *      make the erasure LAUNDER that break into a clean bill of health. Such
 *      rows are counted (`rowsWithoutTolerance`) and named by nothing.
 *   2. DERIVATION. It proves this function reconstructs the writer's hash
 *      inputs EXACTLY — in particular `occurredAt`, which the writer stores as
 *      `to_char(createdAt, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` and this code
 *      reproduces from a `Date` via `toCanonicalTimestamp`. If that
 *      reconstruction were wrong, every control would fail and every
 *      tolerance would be silently absent — so the wrongness shows up as
 *      "no row was excused", loudly, in the integration test, rather than as
 *      a tolerance computed from the wrong bytes.
 *
 * ── PER TENANT, BECAUSE THE CHAIN IS PER TENANT ────────────────────
 *
 * A subject can have acted in several tenants and each has an independent
 * chain. One record in one tenant would leave every OTHER tenant's verifier
 * with no record naming its rows — i.e. still reporting tampering. So the
 * affected rows are grouped by `tenantId` and each group gets its own entry
 * in its own chain, naming only its own rows.
 *
 * ── ORDERING, ESTABLISHED RATHER THAN ASSUMED ──────────────────────
 *
 * The entry is appended at the TAIL of each tenant's chain, chaining off
 * whatever row `appendAuditEntryWithin` finds last. That is unaffected by the
 * pseudonymization: the immutability trigger permits `userId` value -> NULL
 * and nothing else, so no `entryHash` or `previousHash` anywhere in the chain
 * moves, and the tip this entry chains onto is the same row with the same
 * hash it had before the erasure. The entry's own hash therefore does not
 * depend on whether it is written before or after the `updateMany`.
 *
 * It IS written after, for a different reason: the entry asserts that these
 * rows HAVE been pseudonymized, and an assertion made before the statement
 * that makes it true is a prediction. The rows it names are read BEFORE, of
 * course — `updateMany` returns a count, not ids, and after it runs the
 * subject's rows are no longer findable by `userId`.
 *
 * The entry names no row but the ones erased in this transaction, and it
 * carries `userId: null` itself — if it carried the subject, the `updateMany`
 * (or the FK's ON DELETE SET NULL) would pseudonymize the record too, and the
 * record is not in its own named set.
 */
async function recordErasure(
    tx: ErasureDb,
    rowsBefore: ErasureAuditRow[],
): Promise<{ erasureRecordIds: string[]; auditRowsTolerated: number }> {
    const byTenant = new Map<string, ErasureAuditRow[]>();
    for (const row of rowsBefore) {
        const bucket = byTenant.get(row.tenantId);
        if (bucket) bucket.push(row);
        else byTenant.set(row.tenantId, [row]);
    }

    const erasureRecordIds: string[] = [];
    let auditRowsTolerated = 0;

    // Sorted so a multi-tenant erasure writes its records in a deterministic
    // order — the chains are independent, but a stable order makes a test's
    // expectations stable too.
    for (const tenantId of [...byTenant.keys()].sort()) {
        const rows = byTenant.get(tenantId)!;
        const named: ErasureRecordRow[] = [];
        let rowsWithoutTolerance = 0;

        for (const row of rows) {
            const occurredAt = toCanonicalTimestamp(row.createdAt);
            const shared = {
                tenantId: row.tenantId,
                actorType: row.actorType,
                eventType: row.action,
                entityType: row.entity,
                entityId: row.entityId,
                occurredAt,
                detailsJson: row.detailsJson,
                previousHash: row.previousHash,
                version: row.version,
            };

            // THE CONTROL. See this function's docblock — a row that does not
            // recompute to its stored hash right now is already broken, and
            // an erasure must not be able to hide that.
            const preErasure = computeEntryHash({ ...shared, actorUserId: row.userId });
            if (row.entryHash === null || preErasure !== row.entryHash) {
                rowsWithoutTolerance++;
                continue;
            }

            named.push({
                id: row.id,
                postErasureHash: computeEntryHash({ ...shared, actorUserId: null }),
            });
        }

        const entry = await appendAuditEntryWithin(tx, {
            tenantId,
            // NOT the subject. The actor is the erasure job; naming the
            // subject would re-identify them in their own erasure record.
            userId: null,
            actorType: 'JOB',
            entity: ERASURE_RECORD_ENTITY,
            entityId: ERASURE_RECORD_ENTITY_ID,
            action: ERASURE_EXECUTED_ACTION,
            details: `DSAR erasure pseudonymized ${rows.length} audit row(s) in this tenant.`,
            detailsJson: buildErasureRecordDetails(named, {
                auditRowsPseudonymized: rows.length,
                rowsWithoutTolerance,
            }),
        });

        erasureRecordIds.push(entry.id);
        auditRowsTolerated += named.length;
    }

    return { erasureRecordIds, auditRowsTolerated };
}

/** The cascade itself, in one transaction. See {@link eraseUser}. */
async function eraseUserWithin(
    db: ErasureDb,
    userId: string,
    request: { id: string; now: Date } | null,
): Promise<{ receipt: ErasureReceipt; tenantIds: string[] }> {
    return db.$transaction(async (tx) => {
        // ── POSITIVE CONTROL, same reasoning as planErasure's ──────
        //
        // Every count and every zero below is only meaningful once something
        // non-zero has been observed through this same client. A wrong
        // column, a mistyped id, or a connection whose view is narrowed makes
        // an erasure that touched nothing indistinguishable from one that had
        // nothing to touch — and this one reports success. So the subject's
        // own row must be visible first.
        const subject = await tx.user.findUnique({ where: { id: userId } });
        if (!subject) {
            throw new Error(
                `dsar-erasure: subject ${JSON.stringify(userId)} is not visible to this `
                    + 'connection. Refusing rather than reporting an erasure whose every '
                    + 'count would be zero — an absent subject and an unobservable one '
                    + 'produce identical output.',
            );
        }

        // ── REFUSE UP FRONT (#5595) ────────────────────────────────
        //
        // The plan, read through THIS transaction, before the first write.
        // Owner decision 2026-11-14: a subject the immutable audit tables or
        // a stamped decision still name is refused cleanly rather than
        // pseudonymized and then rolled back when the delete fails — and the
        // same answer covers every other RESTRICT reference, because "the
        // plan said it would succeed" must mean the delete does.
        //
        // The RESTRICT FKs remain the enforcement. A blocking row committed
        // after this read still refuses the delete below, and the whole
        // transaction rolls back as before; this check is what makes the
        // ordinary case a refusal with nothing written and a named reason.
        const plan = await planErasure(userId, { db: tx });
        if (plan.blockers.length > 0) {
            throw new ErasureBlockedError(userId, plan.blockers);
        }

        // ── THE WORKSPACES, FOR THE AFTER-COMMIT CLEAN-UP (#5802) ──
        //
        // Every tenant where the subject held a membership, from the audit
        // trail: their own rows AND the rows each membership writer emits
        // naming them (SCIM, org provisioning, tenant creation). Read HERE —
        // after the plan has shown this connection is unconstrained, and
        // before the pseudonymization below nulls the subject's own rows, the
        // half of the evidence that would then be gone. One reader for the
        // erasure and the operator command's plan, so neither keeps a
        // narrower rule. A `TenantMembership` row is a RESTRICT blocker, so
        // none survives to this point to be read instead.
        const workspaces = await readErasureWorkspaces(tx, userId);

        // ── THE REQUEST, RE-READ HERE (#5940) ──────────────────────
        //
        // The command decided on its own read; this is the one that counts,
        // in the transaction that completes the request. A request cancelled,
        // rejected or re-pointed since the plan is refused with nothing
        // written.
        if (request) {
            const row = await readErasureRequest(tx, request.id);
            if (row && row.userId !== null && row.userId !== userId) {
                throw new Error(
                    `dsar-erasure: request ${JSON.stringify(request.id)} is not this subject's. Nothing was written.`,
                );
            }
            // The ERASE stage: a request no preflight stamped within
            // ERASURE_PREFLIGHT_VALID_HOURS is refused here too, so no caller
            // of `eraseUser` erases a request nobody previewed.
            const refusal = await decideErasureRequest(tx, row, request.now, 'ERASE');
            if (refusal) throw new ErasureRequestRefusedError(request.id, refusal);
        }

        // ── THE REGISTER: CLEARED, AND THE REQUEST COMPLETED (#5940) ──
        //
        // Before the delete, while the rows still carry `userId`. The FK's
        // SET NULL then unlinks every request of the subject at the delete.
        const register = await fulfilErasureRequestWithin(tx, {
            userId,
            requestId: request?.id ?? null,
            now: request?.now ?? new Date(),
        });

        // ── AGENT MEMORIES LINKED TO THE SUBJECT (Step 8) ───────────
        //
        // Owner decision D-MEM-10: a memory about a person carries their id
        // (`subjectUserId`, D-MEM-8), and this WHERE finds every one, in every
        // tenant. A name the extraction did not mark as a person's carries no
        // id and is not found (docs/dsar.md). Deleted outright, in this
        // transaction: a refused erasure rolls it back with everything else.
        // The column has no foreign key, so the plan above never sees it.
        const agentMemoriesDeleted = await AgentMemoryRepository.deleteNamingPerson(tx, userId);

        // ── EMPLOYMENT RECORDS (Inflect Business P22) ──────────────
        //
        // Restricted, not erased: the law keeps payroll records for fifty
        // years. `accountUserId` has no foreign key, so the plan never sees
        // it, and this write is what stops the kept record pointing at the
        // erased account.
        const employmentRecordsRestricted = await restrictEmploymentRecordsOf(tx, userId, request?.now ?? new Date());

        // ── PSEUDONYMIZE ───────────────────────────────────────────
        //
        // `where` carries the subject id and nothing else: the trigger grades
        // ONE ROW at a time against a SHAPE, so a statement that nulled
        // `userId` on every row in the table would satisfy it row by row. Not
        // over-anonymizing is an application obligation, and this clause is
        // where it lives.
        //
        // `data` carries ONE column. `AuditLog` has no `@updatedAt`, so
        // nothing else moves and `to_jsonb(NEW) - 'userId' = to_jsonb(OLD) -
        // 'userId'` holds. Adding a second field here is how the hash chain
        // gets rewritten inside something called a pseudonymization.
        //
        // READ FIRST (#2682). `updateMany` returns a count, not ids, and once
        // it has run the subject's rows are no longer findable by `userId` —
        // so the set the erasure record has to name is captured here, while
        // the link still exists. This is a READ; it writes nothing and the
        // `where` is the same subject-only clause.
        const rowsBefore = await tx.auditLog.findMany({ where: { userId } });

        const { count } = await tx.auditLog.updateMany({
            where: { userId },
            data: { userId: null },
        });

        // ── THE READ AND THE WRITE MUST HAVE SEEN THE SAME SET ─────
        //
        // The two statements above run at READ COMMITTED, so each takes its
        // own snapshot. A row for this subject that COMMITS between them is
        // invisible to the `findMany` and updated by the `updateMany` — which
        // is precisely the state this whole change exists to prevent: a
        // pseudonymized row no erasure record names, indistinguishable from
        // tampering at the next verification.
        //
        // The obvious repair — take the named set from `updateMany` instead
        // of the pre-read — is not available, twice over. `updateMany`
        // returns a COUNT, not ids; and `updateManyAndReturn` would hand back
        // POST-update rows, whose `userId` is already NULL, so `recordErasure`
        // could no longer compute the pre-erasure control hash that stops an
        // erasure laundering an already-broken chain.
        //
        // What IS available is the count, and comparing it closes the window
        // without touching the isolation level: a divergence can only mean
        // the set moved under us, and the whole transaction rolls back rather
        // than committing an erasure whose record under-names it. Raising the
        // isolation level to REPEATABLE READ would prevent the divergence
        // instead of detecting it, but that is a change to how every erasure
        // contends, and it is a separate decision.
        if (count !== rowsBefore.length) {
            throw new Error(
                `dsar-erasure: the audit rows for ${JSON.stringify(userId)} changed between the read `
                    + `(${rowsBefore.length} row(s)) and the pseudonymization (${count} row(s)). `
                    + 'Rolling the whole erasure back rather than writing an erasure record that '
                    + 'names a different set than was pseudonymized — a row nulled but unnamed '
                    + 'reads as tampering at the next chain verification. Re-run the erasure; '
                    + 'if it keeps diverging, something is still writing audit entries for this '
                    + 'subject.',
            );
        }

        // ── RECORD THE ERASURE, IN THIS TRANSACTION (#2682) ────────
        //
        // SAME TRANSACTION is the whole point, not an optimisation. A record
        // written separately could be lost while the pseudonymization
        // committed, and the state that leaves behind — de-attributed rows
        // that no record names — is indistinguishable from tampering, which
        // is the bug this is fixing. It is also the state a rollback must not
        // leave: if the hard delete below is refused, this entry goes back
        // with the pseudonymization it describes.
        const { erasureRecordIds, auditRowsTolerated } = await recordErasure(tx, rowsBefore);

        // ── HARD-DELETE THE SUBJECT ────────────────────────────────
        try {
            await tx.user.delete({ where: { id: userId } });
        } catch (error) {
            if (!isReferenceRefusal(error)) throw error;
            throw new Error(
                `dsar-erasure: the hard delete of ${JSON.stringify(userId)} was refused by a `
                    + 'reference to them (an ON DELETE RESTRICT FK, or a required relation). '
                    + 'The whole erasure is rolled back, pseudonymization included — a '
                    + 'half-run erasure cannot be undone. Run planErasure() for the list of '
                    + 'blocking references and resolve them first.',
                { cause: error },
            );
        }

        return {
            receipt: {
                userId,
                auditRowsPseudonymized: count,
                auditRowsDeleted: 0,
                userDeleted: true,
                erasureRecordIds,
                auditRowsTolerated,
                requestCompleted: register.requestCompleted ? request!.id : null,
                registerRequestsCleared: register.requestsCleared,
                agentMemoriesDeleted,
                employmentRecordsRestricted,
            },
            // THE TENANTS WHERE THE SUBJECT HELD A MEMBERSHIP, for the
            // after-commit clean-up above: `readErasureWorkspaces`, read
            // before the pseudonymization (#5802).
            tenantIds: workspaces.tenantIds,
        };
    });
}

// ─────────────────────────────────────────────────────────────────────────
//  DRY RUN — what erasure WOULD do, writing nothing
// ─────────────────────────────────────────────────────────────────────────
//
// WHY THIS IS NOT `eraseUser`, STILL. It was written while `eraseUser` was a
// refusing stub, and the reason it stayed a sibling rather than becoming a
// `dryRun: true` flag on the real function outlives that: the probe in
// tests/helpers/dsar-erasure-probe.ts grades a run as REFUSED, EXECUTED, or
// UNOBSERVED (returned without refusing and without touching the database) —
// and UNOBSERVED is a FAILURE carrying its own `UNOBSERVED_EXECUTION` code,
// because a function that quietly does nothing is indistinguishable from one
// wired to the wrong client. A dry run is exactly that shape, so a reporting
// mode on `eraseUser` would be gradeable only by weakening the oracle.
//
// `eraseUser` executes now. That does NOT make this redundant: it answers,
// before anything irreversible is attempted, which references would refuse the
// hard delete — and since #5595 `eraseUser` asks it first, inside its own
// transaction, and refuses when it lists any blocker. Outside this module only
// the operator command `scripts/dsar-erase.ts` calls them (#5802).
//
// WHY IT READS THE CATALOG RATHER THAN THE PRISMA SCHEMA. The question this
// answers — "which FKs would refuse the Stage 2 hard-delete" — must be
// answered about the DATABASE, not about the file that is supposed to describe
// it. #2367 records 53 statements of drift between main's migrations and
// main's schema, including columns nullable in Prisma and NOT NULL in
// Postgres. A schema-derived answer here would be the kind that is confidently
// wrong.

/** Postgres `confdeltype`, decoded. What happens to a referencing row when its `User` is deleted. */
export type FkDeleteAction = 'CASCADE' | 'RESTRICT' | 'SET NULL' | 'SET DEFAULT' | 'NO ACTION';

const DELETE_ACTION: Record<string, FkDeleteAction> = {
    c: 'CASCADE', r: 'RESTRICT', n: 'SET NULL', d: 'SET DEFAULT', a: 'NO ACTION',
};

/**
 * Why a reference refuses the hard delete. Named so an operator reading a
 * refused plan knows whether "resolve the blockers first" is something they
 * can do (`RESTRICT_REFERENCE`: reassign or remove the row) or something the
 * product deliberately will not let them do (the other two: the row is a
 * record that must keep naming this person).
 */
export type ErasureBlockReason =
    /**
     * The hash-chained, append-only org audit trail names the subject. Its
     * trigger refuses every UPDATE and both user columns are hashed into the
     * chain. Erasing this person needs a pseudonymisation feature that is not
     * built (owner decision, #5595, 2026-11-14).
     */
    | 'IMMUTABLE_AUDIT_TRAIL'
    /**
     * A stamped decision (an access-review verdict or execution, a control
     * exception's approval or rejection, a treatment plan's or milestone's
     * completion) names the subject as its actor, and a pair CHECK or a
     * one-way trigger requires that actor to stay set once stamped.
     */
    | 'STAMPED_DECISION_ACTOR'
    /** Any other `ON DELETE RESTRICT` / `NO ACTION` reference. */
    | 'RESTRICT_REFERENCE';

/**
 * The references into `User` from immutable or stamped records, keyed
 * `Table.column`. Since migration
 * 20261114140000_dsar_erasure_audit_references_restrict every one of them is
 * `ON DELETE RESTRICT`, so the catalog alone would already report them as
 * blockers. They are named here as well for two reasons:
 *
 *   1. THE REASON. A bare RESTRICT says "something points at this subject";
 *      these say why it must keep pointing.
 *   2. THE PLAN MUST MATCH THE DELETE EVEN WHERE THE MIGRATION HAS NOT RUN.
 *      On a database that still declares one of these SET NULL (an image
 *      newer than its schema, a restore), the delete still fails — on the
 *      trigger or the CHECK, part-way through — so a SET NULL edge here is a
 *      blocker too. Counting it as `ATTRIBUTION_ANONYMIZED` was #5595.
 *
 * `AuditLog.userId` is deliberately NOT here: its trigger permits exactly the
 * value -> NULL shape (20260917130000) and `eraseUser` pseudonymizes it
 * explicitly, with an ERASURE_EXECUTED record, before the delete.
 */
export const IMMUTABLE_USER_REFERENCES: Readonly<Record<string, ErasureBlockReason>> = Object.freeze({
    'OrgAuditLog.actorUserId': 'IMMUTABLE_AUDIT_TRAIL',
    'OrgAuditLog.targetUserId': 'IMMUTABLE_AUDIT_TRAIL',
    'AccessReviewConnectedDecision.decidedByUserId': 'STAMPED_DECISION_ACTOR',
    'AccessReviewDecision.decidedByUserId': 'STAMPED_DECISION_ACTOR',
    'AccessReviewDecision.executedByUserId': 'STAMPED_DECISION_ACTOR',
    'ControlException.approvedByUserId': 'STAMPED_DECISION_ACTOR',
    'ControlException.rejectedByUserId': 'STAMPED_DECISION_ACTOR',
    'RiskTreatmentPlan.completedByUserId': 'STAMPED_DECISION_ACTOR',
    'TreatmentMilestone.completedByUserId': 'STAMPED_DECISION_ACTOR',
});

export type ReferenceEffect =
    /** Goes with the User row automatically. */
    | 'DELETED_WITH_USER'
    /** Survives; the link to the subject is dropped. */
    | 'ATTRIBUTION_ANONYMIZED'
    /** The database will REFUSE the delete while these rows exist. */
    | 'BLOCKS_DELETE'
    /** Declared by the schema, but this subject has none. */
    | 'NO_ROWS';

export interface ErasureReference {
    table: string;
    column: string;
    onDelete: FkDeleteAction;
    rows: number;
    effect: ReferenceEffect;
    /** Set exactly when `effect` is `BLOCKS_DELETE`. */
    reason: ErasureBlockReason | null;
}

export interface ErasurePlan {
    userId: string;
    /** AuditLog rows that would be pseudonymized (`userId` -> NULL), never deleted. */
    auditRowsToPseudonymize: number;
    /** Every FK referencing `User`, with what the database would do to it. */
    references: ErasureReference[];
    /** The subset that would REFUSE the hard-delete. Empty means Stage 2 can proceed. */
    blockers: ErasureReference[];
    /** False when anything blocks. A plan is a prediction, not a promise. */
    wouldSucceed: boolean;
    /** Literally zero. This is a read; the field exists so a caller can assert it. */
    writes: 0;
}

/** The slice of a Prisma client this needs. Narrow so a test can supply a fake. */
export interface ErasurePlanDb {
    $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T>;
}

/**
 * Quote a catalog-sourced identifier — by REFUSING anything unexpected rather
 * than escaping it.
 *
 * An allowlist beats an escape here for two reasons. It is the stronger
 * property: escaping accommodates a hostile name, validation declines to have
 * one, and every identifier Prisma generates is `[A-Za-z_][A-Za-z0-9_]*`, so a
 * name outside that set means something is wrong upstream and the right answer
 * is to stop rather than to carry on carefully.
 *
 * It also avoids hand-rolling `"" `-doubling, which is byte-identical to CSV
 * cell escaping — `tests/guards/csv-export-neutralisation` flagged the earlier
 * version of this function for exactly that, correctly by its own heuristic.
 * The guard was wrong about the intent and right about the smell.
 */
function safeIdent(name: string): string {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new Error(
            `dsar-erasure: refusing an unexpected identifier from the catalog: ${JSON.stringify(name)}`,
        );
    }
    return `"${name}"`;
}

/**
 * Report what erasing `userId` WOULD do. Issues only SELECTs and writes nothing.
 *
 * The useful output is `blockers`: docs/dsar.md notes that several
 * User-referencing FKs are ON DELETE RESTRICT and that the Stage 2 hard-delete
 * "cannot succeed until they are resolved", without saying which or how many.
 * This answers that against a real database, per subject.
 */
export async function planErasure(userId: string, options: { db: ErasurePlanDb }): Promise<ErasurePlan> {
    const { db } = options;

    // ── REFUSE A PARTIAL VIEW ──────────────────────────────────────────
    //
    // 200 tables in this schema have RLS enabled, and three of the ones this
    // plan reasons about are among them: AuditLog (the pseudonymization
    // target), TenantMembership and Notification (both RESTRICT, i.e. exactly
    // the blockers). Run on a connection that has dropped to `app_user`, or
    // with `app.tenant_id` set, the counts below are filtered BEFORE they are
    // counted — so this would not merely under-report. It would report
    // `wouldSucceed: true` for a delete the database is going to refuse.
    //
    // That is the worst output this function could produce, it is silent, and
    // every test would still pass. So it refuses instead. A dry run whose view
    // is partial must fail loudly, not round down.
    //
    // Callers: use `runInGlobalContext` (src/lib/db-context.ts), the same
    // context Stage 3's erasure has to use because `app_user` has UPDATE on
    // AuditLog revoked outright.
    const [session] = await db.$queryRawUnsafe<Array<{ role: string; tenant: string | null }>>(
        `SELECT current_user::text AS role, current_setting('app.tenant_id', true) AS tenant`,
    );
    if (session?.role === 'app_user' || (session?.tenant ?? '') !== '') {
        throw new Error(
            'dsar-erasure: planErasure must run without RLS filtering '
                + `(role=${session?.role ?? '?'}, app.tenant_id=${session?.tenant || 'unset'}). `
                + 'Row-level security would hide blocking references and the plan would claim '
                + 'an erasure can succeed when it cannot. Run it via runInGlobalContext.',
        );
    }

    // ── POSITIVE CONTROL: prove the query can SEE ──────────────────────
    //
    // The session check above proves this connection is UNCONSTRAINED. It does
    // not prove the queries below actually observe anything — a wrong column, a
    // mistyped id, a subject that does not exist, and every `count(*)` returns
    // 0 while the session looks perfect. The plan would then report no blockers
    // and `wouldSucceed: true`, which is the same dangerous output by a
    // different route.
    //
    // So: the subject's own row must be visible before any zero below is
    // believed. A zero count is only meaningful once something non-zero has
    // been observed through the same client.
    const [subject] = await db.$queryRawUnsafe<Array<{ n: bigint | number }>>(
        `SELECT count(*)::bigint AS n FROM "User" WHERE "id" = $1`,
        userId,
    );
    if (Number(subject?.n ?? 0) === 0) {
        throw new Error(
            `dsar-erasure: subject ${JSON.stringify(userId)} is not visible to this connection. `
                + 'Refusing rather than reporting a plan whose every count would be zero — '
                + 'an absent subject and an unobservable one produce identical output.',
        );
    }

    // Every FK whose target is `public."User"`, with its delete action,
    // straight from the catalog, from any schema: a module's tables (the
    // Islestone module's `pm`, owner decision 808) name a user as Platform's
    // do. `unnest(conkey) WITH ORDINALITY` expands composite keys rather than
    // silently reading only the first column. A module table is reported as
    // `<schema>.<table>`, a `public` one bare, as before.
    const fks = await db.$queryRawUnsafe<
        Array<{ table_schema: string; table_name: string; column_name: string; confdeltype: string }>
    >(
        `SELECT srcns.nspname AS table_schema,
                src.relname AS table_name,
                att.attname AS column_name,
                c.confdeltype::text AS confdeltype
           FROM pg_constraint c
           JOIN pg_class src ON src.oid = c.conrelid
           JOIN pg_namespace srcns ON srcns.oid = src.relnamespace
           JOIN pg_class tgt ON tgt.oid = c.confrelid
           JOIN pg_namespace tgtns ON tgtns.oid = tgt.relnamespace
           JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON TRUE
           JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum
          WHERE c.contype = 'f' AND tgt.relname = 'User' AND tgtns.nspname = 'public'
          ORDER BY srcns.nspname <> 'public', srcns.nspname, src.relname, att.attname`,
    );

    const references: ErasureReference[] = [];
    for (const fk of fks) {
        const onDelete = DELETE_ACTION[fk.confdeltype] ?? 'NO ACTION';
        const tableRef =
            fk.table_schema === 'public'
                ? safeIdent(fk.table_name)
                : `${safeIdent(fk.table_schema)}.${safeIdent(fk.table_name)}`;
        const table = fk.table_schema === 'public' ? fk.table_name : `${fk.table_schema}.${fk.table_name}`;
        const counted = await db.$queryRawUnsafe<Array<{ n: bigint | number }>>(
            `SELECT count(*)::bigint AS n FROM ${tableRef} WHERE ${safeIdent(fk.column_name)} = $1`,
            userId,
        );
        const rows = Number(counted[0]?.n ?? 0);
        // Checked BEFORE the delete action (#5595): a reference from an
        // immutable or stamped record refuses the delete whatever the
        // catalog's action says — as RESTRICT it refuses up front, as a
        // leftover SET NULL it fails on the trigger or the CHECK part-way.
        const immutable = IMMUTABLE_USER_REFERENCES[`${table}.${fk.column_name}`];
        const effect: ReferenceEffect =
            rows === 0
                ? 'NO_ROWS'
                : immutable
                  ? 'BLOCKS_DELETE'
                  : onDelete === 'CASCADE'
                    ? 'DELETED_WITH_USER'
                    : onDelete === 'SET NULL' || onDelete === 'SET DEFAULT'
                      ? 'ATTRIBUTION_ANONYMIZED'
                      : 'BLOCKS_DELETE';
        const reason: ErasureBlockReason | null =
            effect === 'BLOCKS_DELETE' ? (immutable ?? 'RESTRICT_REFERENCE') : null;
        references.push({ table, column: fk.column_name, onDelete, rows, effect, reason });
    }

    const audit = references.find((r) => r.table === 'AuditLog');
    const blockers = references.filter((r) => r.effect === 'BLOCKS_DELETE');

    return {
        userId,
        auditRowsToPseudonymize: audit?.rows ?? 0,
        references,
        blockers,
        wouldSucceed: blockers.length === 0,
        writes: 0,
    };
}
