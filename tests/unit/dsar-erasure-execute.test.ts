/**
 * `eraseUser` — the irreversible half of DSAR (#2287 Stage 3).
 *
 * WHAT THIS ADDS TO THE PROBE. `tests/guardrails/dsar-workflow-coverage.test.ts`
 * drives the real `eraseUser` through the in-memory oracle in
 * `tests/helpers/dsar-erasure-probe.ts` and grades the RESULT: rows survived,
 * the subject is gone from them, the chain is intact, nobody else moved. That
 * is the GDPR invariant and it is the more important of the two.
 *
 * It cannot see three things, because its client cannot fail:
 *
 *   1. ORDER. The probe's store ends up the same whether the audit rows are
 *      pseudonymized before the `User` row is deleted or after — but on a real
 *      database it is not the same at all. `AuditLog.userId` is ON DELETE SET
 *      NULL, so deleting the subject first would let the DATABASE null those
 *      rows as a side effect of an FK action, and the explicit statement would
 *      then match nothing and report `auditRowsPseudonymized: 0`. Erasure
 *      would still look correct and its evidence would be wrong.
 *   2. ATOMICITY. Several `User`-referencing FKs are ON DELETE RESTRICT, so
 *      the hard delete genuinely can be refused. If the pseudonymization is
 *      not rolled back with it, the trail is permanently de-attributed for a
 *      user who still exists — permanently, because the narrowed
 *      `IMMUTABLE_AUDIT_LOG` trigger permits `userId` value -> NULL and
 *      nothing else. There is no statement that could put it back.
 *   3. THE DEFAULT PATH. The probe always passes `options.db`. Nothing there
 *      exercises the branch that resolves a client on its own — the branch
 *      that has to reach `runInGlobalContext`, because `app_user` has UPDATE
 *      on the audit table REVOKED and every tenant-path context drops to it.
 *
 * So these are behavioural tests with FAILING fakes, not a second reading of
 * the source.
 */
import { ErasureBlockedError, eraseUser } from '@/app-layer/jobs/dsar-erasure';
import { ConflictError } from '@/lib/errors/types';
import { ERASURE_EXECUTED_ACTION } from '@/lib/audit/erasure-record';
import { runInGlobalContext } from '@/lib/db-context';

// Holder rather than a closed-over binding: a jest.mock factory may only
// reference out-of-scope identifiers whose name begins with `mock`.
const mockGlobalDbHolder: { db: unknown } = { db: null };

jest.mock('@/lib/db-context', () => ({
    runInGlobalContext: jest.fn(async (callback: (db: unknown) => Promise<unknown>) =>
        callback(mockGlobalDbHolder.db),
    ),
}));

const SUBJECT = 'user-subject-2287';

interface FakeDb {
    /** Every statement issued, in order, as `table:method`. */
    calls: string[];
    /** What SURVIVED the transaction. A rollback leaves this untouched. */
    committed: { auditRowsNulled: number; userDeleted: boolean; requestCompleted: boolean };
    /** Agent memories naming the subject that the erasure deleted, once committed (Step 8). */
    memories: { deleted: number };
    db: Parameters<typeof eraseUser>[1] extends { db?: infer D } ? D : never;
}

/**
 * A client whose `$transaction` really rolls back.
 *
 * Writes land in `staged` and are promoted to `committed` only when the
 * callback RESOLVES — which is the whole point: a fake that commits
 * unconditionally cannot tell an atomic erasure from a half-run one, and a
 * half-run one is the failure this file exists to catch.
 */
function makeFakeDb(
    options: {
        subjectVisible?: boolean;
        auditRows?: number;
        deleteError?: unknown;
        /**
         * Rows for this subject that COMMIT between the pre-read and the
         * `updateMany` — the READ COMMITTED race (#2682). The read cannot see
         * them, the update touches them anyway, so the erasure record would
         * name fewer rows than were actually pseudonymized.
         */
        rowsCommittedMidTransaction?: number;
        /**
         * The User-referencing FKs the up-front `planErasure` (#5595) reads
         * from the catalog, with this subject's row count for each. Empty by
         * default: a catalog with nothing to block.
         */
        fks?: Array<{ table_name: string; column_name: string; confdeltype: string; rows: number }>;
        /**
         * Rows the workspace read (#5802) returns beside the subject's own:
         * membership records other writers emitted naming the subject.
         */
        membershipRecords?: Array<{ tenantId: string; action: string }>;
        /**
         * The DSAR register row the erasure's own re-read (#5940) returns, and
         * how many workspaces the subject is the sole OWNER of.
         */
        requestRow?: Record<string, unknown> | null;
        soleOwnerTenants?: number;
        /** Agent memories naming the subject (agent memory, Step 8). */
        memoriesNamingSubject?: number;
        /** Employments held for the subject's account and not yet restricted (P22). */
        employmentsOfSubject?: number;
    } = {},
): FakeDb {
    const {
        subjectVisible = true,
        auditRows = 3,
        deleteError,
        rowsCommittedMidTransaction = 0,
        fks = [],
        membershipRecords = [],
        requestRow = null,
        soleOwnerTenants = 0,
    } = options;
    const updatedRows = auditRows + rowsCommittedMidTransaction;

    const calls: string[] = [];
    const committed = { auditRowsNulled: 0, userDeleted: false, requestCompleted: false };
    let staged = { auditRowsNulled: 0, userDeleted: false, requestCompleted: false };
    let stagedMemories = 0;
    const memories = { deleted: 0 };

    const delegates = {
        user: {
            async findUnique(args: { where: { id: string } }) {
                calls.push('user:findUnique');
                return subjectVisible && args.where.id === SUBJECT ? { id: SUBJECT } : null;
            },
            async delete(args: { where: { id: string } }) {
                calls.push('user:delete');
                if (deleteError) throw deleteError;
                staged.userDeleted = args.where.id === SUBJECT;
                return { id: args.where.id };
            },
        },
        auditLog: {
            async findMany(args: { where: { userId: string } }) {
                calls.push(`auditLog:findMany:${JSON.stringify(args)}`);
                // The rows the ERASURE_EXECUTED record (#2682) has to name.
                // Their `entryHash` is deliberately a literal that cannot be
                // the real canonical hash, so `recordErasure`'s pre-erasure
                // control REJECTS every one of them and no tolerance is
                // recorded. That is the honest outcome for a fake that does
                // not hash: the record still gets written (it is evidence of
                // the erasure) and `auditRowsTolerated` is 0. The DB-backed
                // `dsar-erasure-audit-survival.test.ts` is where real
                // tolerances are produced and graded.
                return Array.from({ length: auditRows }, (_, i) => ({
                    id: `audit-${i}`,
                    tenantId: i % 2 === 0 ? 'tenant-a' : 'tenant-b',
                    userId: args.where.userId,
                    actorType: 'USER',
                    entity: 'Control',
                    entityId: `ctrl-${i}`,
                    action: 'CONTROL_UPDATED',
                    detailsJson: { category: 'custom' },
                    previousHash: null,
                    entryHash: 'not-a-real-hash',
                    version: 1,
                    createdAt: new Date('2026-09-20T00:00:00.000Z'),
                }));
            },
            async updateMany(args: { where: { userId: string }; data: { userId: null } }) {
                calls.push(`auditLog:updateMany:${JSON.stringify(args)}`);
                // NOT necessarily `auditRows`: a second snapshot can see rows
                // the `findMany` above could not. Defaults to agreeing.
                staged.auditRowsNulled = updatedRows;
                return { count: updatedRows };
            },
        },
        // Agent memory, Step 8: every memory naming the subject is deleted.
        agentMemory: {
            async deleteMany(args: { where: { subjectUserId: string } }) {
                calls.push(`agentMemory:deleteMany:${JSON.stringify(args)}`);
                const count = args.where.subjectUserId === SUBJECT ? (options.memoriesNamingSubject ?? 0) : 0;
                stagedMemories = count;
                return { count };
            },
        },
        // Inflect Business P22: the subject's employment records are kept,
        // restricted and unlinked from the account.
        erpEmployment: {
            async findMany(args: { where: { accountUserId: string } }) {
                calls.push(`erpEmployment:findMany:${JSON.stringify(args)}`);
                const held = args.where.accountUserId === SUBJECT ? (options.employmentsOfSubject ?? 0) : 0;
                return Array.from({ length: held }, (_, i) => ({ id: `employment-${i + 1}`, tenantId: 'tenant-A' }));
            },
            async updateMany(args: { where: { accountUserId: string; restrictedAt?: unknown }; data: Record<string, unknown> }) {
                calls.push(`erpEmployment:updateMany:${JSON.stringify(args)}`);
                const mine = args.where.accountUserId === SUBJECT && args.where.restrictedAt === null;
                return { count: mine ? (options.employmentsOfSubject ?? 0) : 0 };
            },
        },
        // Their steps on the shared task engine are read as the record is.
        task: {
            async updateMany(args: unknown) {
                calls.push(`task:updateMany:${JSON.stringify(args)}`);
                return { count: 0 };
            },
        },
        // The DSAR register (#5940): the subject's requests are cleared, and
        // the request being fulfilled is completed by a conditional claim.
        dataSubjectRequest: {
            async updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }) {
                calls.push(`dataSubjectRequest:updateMany:${JSON.stringify(args)}`);
                if (args.data.status === 'COMPLETED') {
                    const r = requestRow;
                    const claims = !!r && r.id === args.where.id && r.userId === args.where.userId
                        && r.type === args.where.type && r.status === args.where.status;
                    staged.requestCompleted = claims;
                    return { count: claims ? 1 : 0 };
                }
                return { count: requestRow ? 1 : 0 };
            },
        },
    };

    const db = {
        ...delegates,
        // The erasure record goes through `appendAuditEntryWithin`, which
        // issues raw SQL against "AuditLog" — recorded here so the ordering
        // assertions can see it, and answered with the shapes that writer
        // expects (an array for the chain-tip read, a row count otherwise).
        //
        // Since #5595 it also answers the up-front `planErasure` reads: the
        // session (unconstrained), the subject's visibility, the FK catalog
        // (`fks`) and each reference's count. Recognised by their own text
        // so that the writer's chain-tip read still gets `[]`.
        async $queryRawUnsafe(sql: string, ...values: unknown[]) {
            calls.push(`$raw:$queryRawUnsafe:${JSON.stringify([sql, ...values])}`);
            if (sql.includes('current_user')) return [{ role: 'postgres', tenant: null }];
            if (sql.includes('FROM "User" WHERE')) return [{ n: subjectVisible ? 1 : 0 }];
            if (sql.includes('pg_constraint')) return fks.map(({ rows: _rows, ...fk }) => ({ table_schema: 'public', ...fk }));
            // The workspace read (#5802): the subject's own rows, grouped the
            // way the reader groups them, and any membership records.
            if (sql.includes(`"entity" = 'TenantMembership'`) && sql.includes('FROM "AuditLog"')) {
                if (values[2] !== 0) return [];
                const own = Array.from({ length: auditRows }, (_, i) => (i % 2 === 0 ? 'tenant-a' : 'tenant-b'));
                return [
                    ...[...new Set(own)].map((tenantId) => ({
                        tenantId, userId: values[0], entity: 'Control', entityId: null, action: 'CONTROL_UPDATED',
                        rows: own.filter((t) => t === tenantId).length,
                    })),
                    ...membershipRecords.map((r) => ({
                        tenantId: r.tenantId, userId: null, entity: 'TenantMembership', entityId: values[0], action: r.action, rows: 1,
                    })),
                ];
            }
            if (sql.includes('FROM "OrgAuditLog"') && sql.includes('ANY($2::text[])')) return [];
            if (sql.includes('FROM "DataSubjectRequest"')) return requestRow && requestRow.id === values[0] ? [requestRow] : [];
            if (sql.includes('FROM "TenantMembership" m')) return [{ n: soleOwnerTenants }];
            const counted = /count\(\*\)::bigint AS n FROM "([^"]+)" WHERE "([^"]+)"/.exec(sql);
            if (counted) {
                const fk = fks.find((f) => f.table_name === counted[1] && f.column_name === counted[2]);
                return [{ n: fk?.rows ?? 0 }];
            }
            return [] as unknown[];
        },
        async $executeRawUnsafe(sql: string, ...values: unknown[]) {
            calls.push(`$raw:$executeRawUnsafe:${JSON.stringify([sql, ...values])}`);
            return 1;
        },
        async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
            calls.push('$transaction');
            staged = { auditRowsNulled: 0, userDeleted: false, requestCompleted: false };
            stagedMemories = 0;
            const result = await fn(db);
            memories.deleted = stagedMemories;
            committed.auditRowsNulled = staged.auditRowsNulled;
            committed.userDeleted = staged.userDeleted;
            committed.requestCompleted = staged.requestCompleted;
            return result;
        },
    };

    return { calls, committed, memories, db: db as FakeDb['db'] };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockGlobalDbHolder.db = null;
});

describe('eraseUser — the cascade', () => {
    it('pseudonymizes the audit trail BEFORE deleting the subject', async () => {
        const fake = makeFakeDb();
        await eraseUser(SUBJECT, { db: fake.db });

        // The order is the assertion. Reversing these two lines in the
        // implementation leaves the probe oracle green and makes the receipt
        // lie on a real database, where AuditLog.userId is ON DELETE SET NULL.
        //
        // #2682 ADDED THREE THINGS TO THIS SEQUENCE, and each one's POSITION
        // is the claim, not its presence:
        //
        //   auditLog:findMany BEFORE updateMany — `updateMany` returns a
        //     count, not ids, and afterwards the subject's rows are no longer
        //     findable by `userId`. Read it later and the erasure record
        //     names nothing.
        //   the $raw block AFTER updateMany — the ERASURE_EXECUTED entry
        //     asserts these rows HAVE been pseudonymized. Written first it
        //     would be a prediction.
        //   the $raw block BEFORE user:delete — it is inside the same
        //     transaction as the delete, so a refused delete rolls the record
        //     back along with the pseudonymization it describes. That is the
        //     "same transaction" constraint of the owner decision, and this
        //     line is where a future refactor that moves the record outside
        //     the transaction reddens.
        //
        // The fixture spans TWO tenants (see `findMany` above), so the $raw
        // block repeats per tenant — the chain is per-tenant and one record
        // in one tenant would leave the other's verifier still reporting
        // tampering.
        // #5595 — the up-front plan reads come first, before any write: the
        // session, the subject's visibility, the FK catalog (empty here, so
        // no per-reference counts follow).
        const PLAN_READS = [
            '$raw:$queryRawUnsafe',     // session role / app.tenant_id
            '$raw:$queryRawUnsafe',     // the subject's own row
            '$raw:$queryRawUnsafe',     // every FK into "User"
        ];
        // #5802 — the workspace read, after the plan and before the first
        // write: the pseudonymization nulls the subject's own rows, half of
        // what it reads.
        const DISCOVERY_READS = [
            '$raw:$queryRawUnsafe',     // AuditLog: own rows + membership records
            '$raw:$queryRawUnsafe',     // OrgAuditLog: org-admin fan-outs
        ];
        const RAW_APPEND = [
            '$raw:$executeRawUnsafe',   // pg_advisory_xact_lock for this tenant
            '$raw:$queryRawUnsafe',     // chain tip
            '$raw:$executeRawUnsafe',   // INSERT the ERASURE_EXECUTED row
        ];
        expect(fake.calls.map((c) => c.split(':').slice(0, 2).join(':'))).toEqual([
            '$transaction',
            'user:findUnique',
            ...PLAN_READS,
            ...DISCOVERY_READS,
            // #5940 — the register, before the delete while its rows still
            // carry `userId`: the subject's requests cleared (no request
            // named here, so nothing is completed).
            'dataSubjectRequest:updateMany',
            // Agent memory, Step 8 — the memories naming the subject.
            'agentMemory:deleteMany',
            // Inflect Business P22: the employment records, restricted, then
            // unlinked where an earlier act had restricted them.
            'erpEmployment:findMany',
            'erpEmployment:updateMany',
            'erpEmployment:updateMany',
            'auditLog:findMany',
            'auditLog:updateMany',
            ...RAW_APPEND,
            ...RAW_APPEND,
            'user:delete',
        ]);
    });

    it('writes the erasure record through the sanctioned AuditLog writer, per tenant', async () => {
        const fake = makeFakeDb();
        const receipt = await eraseUser(SUBJECT, { db: fake.db });

        // One ERASURE_EXECUTED entry per tenant the erasure touched. The
        // fixture's three rows span two tenants, so two records — an
        // implementation that wrote one (or wrote it for the "current"
        // tenant only) leaves the other chain unexplained.
        expect(receipt.erasureRecordIds).toHaveLength(2);
        expect(new Set(receipt.erasureRecordIds).size).toBe(2);

        const inserts = fake.calls.filter((c) => c.includes('INSERT INTO \\"AuditLog\\"'));
        expect(inserts).toHaveLength(2);

        // COUNTED rather than asserted per-iteration with `toContain`. The
        // loop form read `for (const insert of inserts) expect(insert)
        // .toContain(...)`, and `assertion-needle-uniqueness-ratchet`'s
        // `UNANALYSABLE_READ_BASELINE` went up by exactly 3 for it — a
        // loop binding is a subject its analyser cannot resolve
        // (`binding-not-resolvable`), which is a blind spot whether or not
        // this particular assertion is sound. Filtering says the same thing
        // with a denominator the ratchet can read, and a failure names how
        // many of the two inserts satisfied it rather than stopping at the
        // first.
        //
        // The entry's actor is the JOB and its userId is NULL. Naming the
        // subject would re-identify them in their own erasure record — and
        // the record would then be pseudonymized by the very `updateMany` it
        // describes, leaving it outside its own named set.
        expect(inserts.filter((c) => c.includes(ERASURE_EXECUTED_ACTION))).toHaveLength(2);
        expect(inserts.filter((c) => c.includes('JOB'))).toHaveLength(2);
        expect(inserts.filter((c) => c.includes(SUBJECT))).toEqual([]);

        // This fake cannot produce a real canonical hash, so the pre-erasure
        // control in `recordErasure` rejects every row and NO tolerance is
        // recorded. Asserted rather than left implicit: it is the difference
        // between "the record was written" and "the record excuses anything".
        expect(receipt.auditRowsTolerated).toBe(0);
    });

    it('nulls userId for the subject ONLY, and writes no other column', async () => {
        const fake = makeFakeDb();
        await eraseUser(SUBJECT, { db: fake.db });

        const update = fake.calls.find((c) => c.startsWith('auditLog:updateMany:'))!;
        const args = JSON.parse(update.slice('auditLog:updateMany:'.length));
        // The trigger grades ONE ROW at a time against a SHAPE, so it cannot
        // tell the subject's rows from anybody else's. The `where` is the only
        // thing standing between erasure and anonymizing the whole table.
        expect(args.where).toEqual({ userId: SUBJECT });
        // And exactly one column moves — `to_jsonb(NEW) - 'userId' =
        // to_jsonb(OLD) - 'userId'` is the database half of this.
        expect(args.data).toEqual({ userId: null });
    });

    it('reports what it did, and that it deleted no audit rows', async () => {
        const fake = makeFakeDb({ auditRows: 7 });
        const receipt = await eraseUser(SUBJECT, { db: fake.db });

        expect(receipt).toEqual({
            userId: SUBJECT,
            auditRowsPseudonymized: 7,
            auditRowsDeleted: 0,
            userDeleted: true,
            // #2682 — two tenants in the fixture, so two records. Ids are
            // generated, so the shape is asserted rather than the values.
            erasureRecordIds: expect.arrayContaining([expect.any(String)]),
            auditRowsTolerated: 0,
            // #5940 — no request named, so none completed; the register
            // fake holds no request of the subject to clear.
            requestCompleted: null,
            registerRequestsCleared: 0,
            // Agent memory, Step 8: none named the subject in this fixture.
            agentMemoriesDeleted: 0,
            // Inflect Business P22: no employment held for the subject here.
            employmentRecordsRestricted: 0,
        });
        expect(receipt.erasureRecordIds).toHaveLength(2);
        expect(fake.committed).toEqual({ auditRowsNulled: 7, userDeleted: true, requestCompleted: false });
    });

    it('runs the whole cascade inside ONE transaction', async () => {
        const fake = makeFakeDb();
        await eraseUser(SUBJECT, { db: fake.db });
        expect(fake.calls.filter((c) => c === '$transaction')).toHaveLength(1);
        // …and every statement is inside it.
        expect(fake.calls[0]).toBe('$transaction');
    });
});

describe('eraseUser — the refusals', () => {
    it('refuses an empty subject id before opening a transaction', async () => {
        const fake = makeFakeDb();
        await expect(eraseUser('', { db: fake.db })).rejects.toThrow(/without a subject id/i);
        expect(fake.calls).toEqual([]);
    });

    it('refuses a subject it cannot see, rather than reporting an empty erasure', async () => {
        // A wrong column, a mistyped id, or a connection whose view is
        // narrowed makes every count zero — and an erasure that touched
        // nothing reports success. An absent subject and an unobservable one
        // produce identical output, so neither is believed.
        const fake = makeFakeDb({ subjectVisible: false });
        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toThrow(
            /not visible to this connection/i,
        );
        expect(fake.calls).toEqual(['$transaction', 'user:findUnique']);
        expect(fake.committed).toEqual({ auditRowsNulled: 0, userDeleted: false, requestCompleted: false });
    });

    it('rolls the pseudonymization BACK when a RESTRICT reference refuses the delete', async () => {
        // THE failure this file exists for. The pseudonymization has already
        // succeeded by the time the delete is refused; if it is not undone
        // with it, the trail is de-attributed for a user who still exists —
        // and the narrowed trigger permits value -> NULL only, so there is no
        // statement that could restore it.
        const p2003 = Object.assign(new Error('Foreign key constraint violated'), {
            code: 'P2003',
        });
        const fake = makeFakeDb({ deleteError: p2003 });

        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toThrow(
            /refused by a reference to them/i,
        );
        // It ATTEMPTED the pseudonymization…
        expect(fake.calls.some((c) => c.startsWith('auditLog:updateMany'))).toBe(true);
        // …and nothing survived.
        expect(fake.committed).toEqual({ auditRowsNulled: 0, userDeleted: false, requestCompleted: false });
    });

    it('sends the operator to planErasure rather than surfacing P2003', async () => {
        const fake = makeFakeDb({
            deleteError: Object.assign(new Error('Foreign key constraint violated on the (not available)'), {
                code: 'P2003',
            }),
        });
        const error = await eraseUser(SUBJECT, { db: fake.db }).catch((e: Error) => e);
        expect((error as Error).message).toMatch(/planErasure/);
        // The original is kept as the cause — the translation adds context, it
        // does not discard the database's own answer.
        expect(((error as Error).cause as { code?: string })?.code).toBe('P2003');
    });

    it('does NOT translate an error that is not a reference refusal', async () => {
        // A connection drop is not "resolve the blocking references", and
        // saying so would send an operator hunting for FKs that are fine.
        const boom = Object.assign(new Error('connection terminated'), { code: 'P1017' });
        const fake = makeFakeDb({ deleteError: boom });
        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toThrow(/connection terminated/);
    });
});

describe('eraseUser — refuses UP FRONT when the plan has blockers (#5595)', () => {
    // Owner decision 2026-11-14. A subject named by an immutable audit table
    // (or any other refusing reference) is refused BEFORE the first write —
    // not pseudonymized and then rolled back when the delete fails.
    const NO_WRITES = (calls: string[]) =>
        calls.filter(
            (c) => c.startsWith('auditLog:') || c === 'user:delete' || c.startsWith('$raw:$executeRawUnsafe'),
        );

    it('refuses a subject the org audit trail names, with a typed error and nothing written', async () => {
        const fake = makeFakeDb({
            fks: [{ table_name: 'OrgAuditLog', column_name: 'targetUserId', confdeltype: 'r', rows: 2 }],
        });
        const error = await eraseUser(SUBJECT, { db: fake.db }).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ErasureBlockedError);
        expect(error).toBeInstanceOf(ConflictError);
        expect((error as ErasureBlockedError).blockers).toEqual([
            expect.objectContaining({
                table: 'OrgAuditLog',
                column: 'targetUserId',
                rows: 2,
                effect: 'BLOCKS_DELETE',
                reason: 'IMMUTABLE_AUDIT_TRAIL',
            }),
        ]);
        expect(NO_WRITES(fake.calls)).toEqual([]);
        expect(fake.committed).toEqual({ auditRowsNulled: 0, userDeleted: false, requestCompleted: false });
    });

    it('refuses on a STALE SET NULL edge too — the database it is planning against may predate the migration', async () => {
        // The #5595 defect itself: SET NULL into an immutable or stamped
        // record was counted as non-blocking, and the delete then failed
        // part-way on the trigger or the CHECK.
        const fake = makeFakeDb({
            fks: [{ table_name: 'ControlException', column_name: 'approvedByUserId', confdeltype: 'n', rows: 1 }],
        });
        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toMatchObject({
            name: 'ErasureBlockedError',
            blockers: [expect.objectContaining({ onDelete: 'SET NULL', reason: 'STAMPED_DECISION_ACTOR' })],
        });
        expect(NO_WRITES(fake.calls)).toEqual([]);
    });

    it('refuses any other RESTRICT reference up front as well, named as such', async () => {
        const fake = makeFakeDb({
            fks: [{ table_name: 'TenantMembership', column_name: 'userId', confdeltype: 'r', rows: 1 }],
        });
        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toMatchObject({
            name: 'ErasureBlockedError',
            blockers: [expect.objectContaining({ table: 'TenantMembership', reason: 'RESTRICT_REFERENCE' })],
        });
        expect(NO_WRITES(fake.calls)).toEqual([]);
    });

    it('POSITIVE CONTROL — references that do not refuse (CASCADE, AuditLog SET NULL, an immutable one with no rows) let it run', async () => {
        const fake = makeFakeDb({
            fks: [
                { table_name: 'AuditLog', column_name: 'userId', confdeltype: 'n', rows: 3 },
                { table_name: 'Session', column_name: 'userId', confdeltype: 'c', rows: 2 },
                { table_name: 'OrgAuditLog', column_name: 'actorUserId', confdeltype: 'r', rows: 0 },
            ],
        });
        const receipt = await eraseUser(SUBJECT, { db: fake.db });
        expect(receipt.userDeleted).toBe(true);
        expect(fake.committed).toEqual({ auditRowsNulled: 3, userDeleted: true, requestCompleted: false });
    });
});

describe('eraseUser — the default client', () => {
    it('resolves its client through runInGlobalContext, never a tenant context', async () => {
        // `app_user` has UPDATE on the audit table REVOKED and every
        // tenant-path context (`withTenantDb` / `runInTenantContext` /
        // `runInTenantJobContext`) does `SET LOCAL ROLE app_user`, so an
        // erasure run from one of them cannot write at all. This branch is the
        // only thing that chooses; the probe never exercises it because it
        // always injects `options.db`.
        const fake = makeFakeDb();
        mockGlobalDbHolder.db = fake.db;

        // The after-commit provider clean-up (Step 5c) reads through a client
        // of its own; it is held out here so the count is the ERASURE's alone.
        const receipt = await eraseUser(SUBJECT, { afterCommit: async () => undefined });

        expect(runInGlobalContext).toHaveBeenCalledTimes(1);
        expect(receipt.userDeleted).toBe(true);
        expect(fake.committed.userDeleted).toBe(true);
    });

    it('does not reach for a client at all when one is injected', async () => {
        const fake = makeFakeDb();
        // The erasure's own client; the Step 5c hook's is held out, as above.
        await eraseUser(SUBJECT, { db: fake.db, afterCommit: async () => undefined });
        expect(runInGlobalContext).not.toHaveBeenCalled();
    });
});


describe('eraseUser — the read and the write must have seen the same rows (#2682)', () => {
    // The pre-read and the `updateMany` are two statements at READ COMMITTED,
    // so each takes its own snapshot. A row for this subject that commits
    // between them is invisible to the read and pseudonymized by the write —
    // leaving a de-attributed row no ERASURE_EXECUTED entry names, which is
    // exactly the false positive this whole change removes.
    //
    // It cannot be closed by taking the named set from the write instead:
    // `updateMany` returns a count and no ids, and `updateManyAndReturn` would
    // hand back POST-update rows whose `userId` is already NULL — so
    // `recordErasure` could no longer compute the PRE-erasure control hash
    // that stops an erasure laundering an already-broken chain. What the count
    // does support is detection, and a divergence rolls the whole thing back.

    it('refuses, and rolls back, when a row appears between the read and the update', async () => {
        const fake = makeFakeDb({ auditRows: 3, rowsCommittedMidTransaction: 1 });

        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toThrow(
            /changed between the read \(3 row\(s\)\) and the pseudonymization \(4 row\(s\)\)/,
        );

        // A refusal that still committed would be worse than no check at all:
        // the rows are nulled, the subject is gone, and the record under-names.
        expect(fake.committed.auditRowsNulled).toBe(0);
        expect(fake.committed.userDeleted).toBe(false);
    });

    it('POSITIVE CONTROL — the identical fake with no interleaved row succeeds', async () => {
        // Same construction, same 3 rows; the ONLY difference is that the two
        // snapshots agree. Without this pair, the red above could just mean
        // the fake never worked.
        const fake = makeFakeDb({ auditRows: 3 });

        const receipt = await eraseUser(SUBJECT, { db: fake.db });

        expect(receipt.auditRowsPseudonymized).toBe(3);
        expect(fake.committed.auditRowsNulled).toBe(3);
        expect(fake.committed.userDeleted).toBe(true);
    });

    it('the refusal is raised BEFORE the subject is deleted', async () => {
        // Ordering matters for what the rollback has to undo — and on a real
        // database the hard delete is the irreversible half.
        const fake = makeFakeDb({ auditRows: 2, rowsCommittedMidTransaction: 3 });

        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toThrow(/dsar-erasure/);

        expect(fake.calls).not.toContain('user:delete');
    });
});

describe('eraseUser — the provider clean-up runs AFTER the commit, never inside it (Step 5c, #4166)', () => {
    // Owner decision 7 of docs/claude-managed-agents-design.md: after the
    // erasure's transaction commits, every KEPT Managed Agents session in every
    // tenant where the person held a membership is deleted. The hook is handed
    // the tenants; the DB-backed suite (`managed-agents-cleanup.test.ts`)
    // proves what the default hook deletes.
    it('hands the hook the tenants the subject acted in, once the transaction has committed', async () => {
        const fake = makeFakeDb();
        const seen: Array<{ tenants: readonly string[]; committed: boolean }> = [];
        await eraseUser(SUBJECT, {
            db: fake.db,
            afterCommit: async (tenants) => {
                seen.push({ tenants, committed: fake.committed.userDeleted });
            },
        });
        // The fixture's rows span two tenants; the hook ran with the erasure committed.
        expect(seen).toEqual([{ tenants: ['tenant-a', 'tenant-b'], committed: true }]);
    });

    it('hands the hook a workspace where the subject never acted but a membership writer named them (#5802)', async () => {
        // tenant-c holds no row the subject wrote: SCIM added them there.
        // Before #5802 the tenants came off the subject's own rows only, and
        // tenant-c was never cleaned up.
        const fake = makeFakeDb({ membershipRecords: [{ tenantId: 'tenant-c', action: 'SCIM_USER_CREATED' }] });
        const seen: Array<readonly string[]> = [];
        await eraseUser(SUBJECT, { db: fake.db, afterCommit: async (tenants) => { seen.push(tenants); } });
        expect(seen).toEqual([['tenant-a', 'tenant-b', 'tenant-c']]);
    });

    it('never runs the hook for an erasure that rolled back', async () => {
        const fake = makeFakeDb({ deleteError: Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' }) });
        const hook = jest.fn(async () => undefined);
        await expect(eraseUser(SUBJECT, { db: fake.db, afterCommit: hook })).rejects.toThrow(/refused by a reference/i);
        expect(hook).not.toHaveBeenCalled();
    });
});

describe('eraseUser — the DSAR register request it fulfils (#5940)', () => {
    const NOW = new Date('2026-11-25T12:00:00.000Z');
    const REQUEST_ID = 'ckrequest0000000000000001';
    const row = (overrides: Record<string, unknown> = {}) => ({
        id: REQUEST_ID,
        userId: SUBJECT,
        type: 'ERASURE',
        status: 'IN_PROGRESS',
        verifiedAt: new Date(NOW.getTime() - 25 * 3_600_000),
        completedAt: null,
        subjectKind: 'ACCOUNT',
        // A preflight stamped it two hours ago (#5940, third round).
        erasurePreflightAt: new Date(NOW.getTime() - 2 * 3_600_000),
        ...overrides,
    });
    const argsOf = (call: string) => JSON.parse(call.slice('dataSubjectRequest:updateMany:'.length));

    it('re-reads the request in its own transaction, clears the register and completes the request BEFORE the delete', async () => {
        const fake = makeFakeDb({ requestRow: row() });
        const receipt = await eraseUser(SUBJECT, { db: fake.db, request: { id: REQUEST_ID, now: NOW } });
        expect(receipt.requestCompleted).toBe(REQUEST_ID);
        expect(fake.committed.requestCompleted).toBe(true);
        const writes = fake.calls.filter((c) => c.startsWith('dataSubjectRequest:updateMany'));
        expect(writes).toHaveLength(2);
        // Every request of the subject loses the two columns that could name them.
        // The preflight stamp is not among them: it is evidence and stays.
        expect(argsOf(writes[0])).toEqual({ where: { userId: SUBJECT }, data: { fulfilmentNotes: null, exportUrl: null } });
        // The request is completed by a claim on its exact expected state.
        expect(argsOf(writes[1])).toEqual({
            where: { id: REQUEST_ID, userId: SUBJECT, type: 'ERASURE', status: 'IN_PROGRESS' },
            data: { status: 'COMPLETED', completedAt: NOW.toISOString() },
        });
        const order = fake.calls.map((c) => c.split(':').slice(0, 2).join(':'));
        expect(order.lastIndexOf('dataSubjectRequest:updateMany')).toBeLessThan(order.indexOf('user:delete'));
        // The request was read inside the transaction, after it opened.
        const read = fake.calls.findIndex((c) => c.includes('DataSubjectRequest') && c.startsWith('$raw:$queryRawUnsafe'));
        expect(read).toBeGreaterThan(fake.calls.indexOf('$transaction'));
    });

    it.each<[string, Record<string, unknown> | null, string]>([
        ['still cooling off', row({ verifiedAt: new Date(NOW.getTime() - 3_600_000) }), 'COOLING_OFF'],
        ['cancelled since the plan', row({ status: 'CANCELED' }), 'REQUEST_CANCELED'],
        ['not started', row({ status: 'VERIFIED' }), 'NOT_IN_PROGRESS'],
        ['gone', null, 'REQUEST_NOT_FOUND'],
        // The stamp is asked inside the transaction too, so no caller of
        // eraseUser erases a request nobody previewed (third round).
        ['no preflight ever stamped', row({ erasurePreflightAt: null }), 'NOT_PREFLIGHTED'],
        ['stamped 25 hours ago', row({ erasurePreflightAt: new Date(NOW.getTime() - 25 * 3_600_000) }), 'PREFLIGHT_EXPIRED'],
    ])('refuses a request %s, and writes nothing', async (_label, requestRow, reason) => {
        const fake = makeFakeDb({ requestRow });
        const err = await eraseUser(SUBJECT, { db: fake.db, request: { id: REQUEST_ID, now: NOW } }).catch((e: unknown) => e);
        expect((err as { name?: string }).name).toBe('ErasureRequestRefusedError');
        expect((err as { refusal?: { reason: string } }).refusal?.reason).toBe(reason);
        expect(fake.calls.filter((c) => /^[a-zA-Z]+:(updateMany|delete)/.test(c))).toEqual([]);
        expect(fake.committed).toEqual({ auditRowsNulled: 0, userDeleted: false, requestCompleted: false });
    });

    it('refuses a sole OWNER (LAST_OWNER), and writes nothing', async () => {
        const fake = makeFakeDb({ requestRow: row(), soleOwnerTenants: 1 });
        const err = await eraseUser(SUBJECT, { db: fake.db, request: { id: REQUEST_ID, now: NOW } }).catch((e: unknown) => e);
        expect((err as { refusal?: { rejection?: string } }).refusal?.rejection).toBe('last_owner');
        expect(fake.committed.userDeleted).toBe(false);
    });

    it('refuses a request that names another subject', async () => {
        const fake = makeFakeDb({ requestRow: row({ userId: 'someone-else' }) });
        await expect(eraseUser(SUBJECT, { db: fake.db, request: { id: REQUEST_ID, now: NOW } })).rejects.toThrow(/not this subject's/);
        expect(fake.committed.userDeleted).toBe(false);
    });
});

describe('eraseUser — agent memories naming the subject (agent memory, Step 8, D-MEM-10)', () => {
    it('deletes them in the transaction, by the subject id alone, before the subject is deleted', async () => {
        const fake = makeFakeDb({ memoriesNamingSubject: 4 });
        const receipt = await eraseUser(SUBJECT, { db: fake.db });

        expect(receipt.agentMemoriesDeleted).toBe(4);
        expect(fake.memories.deleted).toBe(4);
        const memoryCall = fake.calls.find((c) => c.startsWith('agentMemory:deleteMany:'));
        expect(JSON.parse(memoryCall!.slice('agentMemory:deleteMany:'.length))).toEqual({
            where: { subjectUserId: SUBJECT },
        });
        const order = fake.calls.map((c) => c.split(':').slice(0, 2).join(':'));
        expect(order.indexOf('$transaction')).toBeLessThan(order.indexOf('agentMemory:deleteMany'));
        expect(order.indexOf('agentMemory:deleteMany')).toBeLessThan(order.indexOf('user:delete'));
    });

    it('a refused erasure rolls the memory delete back with everything else', async () => {
        const refusal = Object.assign(new Error('fk'), { code: 'P2003' });
        const fake = makeFakeDb({ memoriesNamingSubject: 4, deleteError: refusal });
        await expect(eraseUser(SUBJECT, { db: fake.db })).rejects.toThrow();
        expect(fake.calls.some((c) => c.startsWith('agentMemory:deleteMany:'))).toBe(true);
        expect(fake.memories.deleted).toBe(0);
    });
});

describe('eraseUser: employment records kept by law (Inflect Business P22, U21)', () => {
    it('restricts and unlinks them in the transaction, and deletes none', async () => {
        const fake = makeFakeDb({ employmentsOfSubject: 2 });
        const receipt = await eraseUser(SUBJECT, { db: fake.db });

        expect(receipt.employmentRecordsRestricted).toBe(2);
        const calls = fake.calls.filter((c) => c.startsWith('erpEmployment:'));
        expect(calls.map((c) => c.split(':')[1])).toEqual(['findMany', 'updateMany', 'updateMany']);
        const [restrict, unlink] = calls.slice(1).map((c) => JSON.parse(c.slice('erpEmployment:updateMany:'.length)));
        expect(restrict.where).toEqual({ accountUserId: SUBJECT, restrictedAt: null });
        expect(restrict.data).toMatchObject({ restrictionBasis: 'DSAR_ERASURE', accountUserId: null, version: { increment: 1 } });
        expect(unlink.where).toEqual({ accountUserId: SUBJECT, restrictedAt: { not: null } });
        expect(unlink.data).toEqual({ accountUserId: null, version: { increment: 1 } });
        // Their open steps are read only by whoever may still open the record.
        const [steps, ...more] = fake.calls.filter((c) => c.startsWith('task:'));
        expect(more).toEqual([]);
        expect(steps).toContain('employment-2');
        expect(steps).toContain('ERP_HR_RESTRICTED');
    });
});
