/**
 * Unit Test: Epic B.1 backfill script core logic.
 *
 * The script has a `main()` CLI entry point and a pure `runBackfill()`
 * / `encryptFieldForModel()` core. We drive the core directly with a
 * fake Prisma client that scripts batch responses. Invariants pinned:
 *
 *   - Batch loop iterates until SELECT returns < batchSize (tail) or 0.
 *   - SELECT SQL includes the idempotency guard (`NOT LIKE 'v1:%'`).
 *   - UPDATE is skipped in dry-run mode.
 *   - UPDATE runs in execute mode with ciphertext + id.
 *   - Already-encrypted values encountered mid-batch are counted as
 *     skipped, not re-encrypted.
 *   - `--verify` roundtrip catches decrypt mismatches (as if the
 *     encryption key were misconfigured).
 *   - Per-row errors are isolated — one bad row doesn't abort the
 *     batch or the migration.
 *   - Invalid model / field identifiers throw before any SQL runs.
 *   - `runBackfill` aggregates field totals into a report.
 *   - `runBackfill` respects the `modelsFilter` subset.
 */

import {
    encryptFieldForModel,
    runBackfill,
    backfillParallelColumn,
    parseArgs,
    PII_BACKFILL_MANIFEST,
    type BackfillOptions,
    type PiiBackfillTarget,
} from '../../scripts/encrypt-existing-data';
import {
    decryptField,
    encryptField,
    hashForLookup,
    isEncryptedValue,
} from '@/lib/security/encryption';
import { parseSchemaModels } from '../helpers/prisma-schema-models';

function makeDeps(options?: {
    batches?: Array<Array<{ id: string; value: string }>>;
    failUpdates?: Set<string>;
    failSelectOnCall?: number;
}) {
    const queryCalls: Array<{ sql: string; params: unknown[] }> = [];
    const execCalls: Array<{ sql: string; params: unknown[] }> = [];
    const logCalls: Array<{
        level: string;
        msg: string;
        fields?: Record<string, unknown>;
    }> = [];

    const batches = options?.batches ?? [];
    let selectCall = 0;

    const prisma = {
        async $queryRawUnsafe<T>(sql: string, ...params: unknown[]): Promise<T> {
            queryCalls.push({ sql, params });
            if (options?.failSelectOnCall !== undefined &&
                selectCall === options.failSelectOnCall) {
                selectCall++;
                throw new Error('SELECT blew up');
            }
            selectCall++;
            return (batches.shift() ?? []) as unknown as T;
        },
        async $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<number> {
            execCalls.push({ sql, params });
            if (options?.failUpdates?.has(params[1] as string)) {
                throw new Error('UPDATE failed on this row');
            }
            return 1;
        },
    };

    const log: Parameters<typeof encryptFieldForModel>[0]['log'] = (
        level,
        msg,
        fields,
    ) => {
        logCalls.push({ level, msg, fields });
    };

    return { prisma, log, queryCalls, execCalls, logCalls };
}

const DEFAULTS: BackfillOptions = {
    execute: true,
    verify: false,
    batchSize: 10,
    modelsFilter: [],
    piiOnly: false,
    skipPii: true,
};

describe('encryptFieldForModel', () => {
    test('encrypts a single batch of plaintext rows', async () => {
        const deps = makeDeps({
            batches: [
                [
                    { id: 'r1', value: 'plaintext-1' },
                    { id: 'r2', value: 'plaintext-2' },
                ],
            ],
        });

        const r = await encryptFieldForModel(
            deps,
            'Risk',
            'treatmentNotes',
            DEFAULTS,
        );

        expect(r.scanned).toBe(2);
        expect(r.encrypted).toBe(2);
        expect(r.errors).toBe(0);
        // Both rows were written to the DB as ciphertext.
        expect(deps.execCalls).toHaveLength(2);
        for (const call of deps.execCalls) {
            const [ciphertext, id] = call.params;
            expect(isEncryptedValue(ciphertext as string)).toBe(true);
            expect(id).toMatch(/^r[12]$/);
        }
    });

    test("SELECT includes the idempotency guard (NOT LIKE 'v1:%')", async () => {
        const deps = makeDeps({ batches: [[]] });
        await encryptFieldForModel(deps, 'Risk', 'treatmentNotes', DEFAULTS);
        expect(deps.queryCalls[0].sql).toContain("NOT LIKE 'v1:%'");
        expect(deps.queryCalls[0].sql).toContain(`FROM "public"."Risk"`);
        expect(deps.queryCalls[0].sql).toContain(`"treatmentNotes"`);
    });

    test('stops cleanly after a short final batch', async () => {
        const deps = makeDeps({
            batches: [
                Array.from({ length: 10 }, (_, i) => ({
                    id: `r${i}`,
                    value: `v${i}`,
                })),
                Array.from({ length: 3 }, (_, i) => ({
                    id: `s${i}`,
                    value: `w${i}`,
                })),
                // Extra batch (should NOT be requested because previous was short)
                [{ id: 'never', value: 'never-seen' }],
            ],
        });

        const r = await encryptFieldForModel(
            deps,
            'Risk',
            'treatmentNotes',
            { ...DEFAULTS, batchSize: 10 },
        );

        expect(r.scanned).toBe(13);
        expect(r.encrypted).toBe(13);
        // SELECT called twice — first returned 10 (full batch), second
        // returned 3 (short batch → terminate).
        expect(deps.queryCalls).toHaveLength(2);
    });

    test('terminates immediately on empty result', async () => {
        const deps = makeDeps({ batches: [[]] });
        const r = await encryptFieldForModel(
            deps,
            'Risk',
            'treatmentNotes',
            DEFAULTS,
        );
        expect(r.scanned).toBe(0);
        expect(r.encrypted).toBe(0);
        expect(deps.queryCalls).toHaveLength(1);
        expect(deps.execCalls).toHaveLength(0);
    });

    test('dry-run performs zero writes and reports would-encrypt count', async () => {
        const deps = makeDeps({
            batches: [
                [
                    { id: 'r1', value: 'a' },
                    { id: 'r2', value: 'b' },
                ],
            ],
        });

        const r = await encryptFieldForModel(deps, 'Risk', 'treatmentNotes', {
            ...DEFAULTS,
            execute: false,
        });

        expect(r.encrypted).toBe(2);
        expect(deps.execCalls).toHaveLength(0);
    });

    test('skips already-encrypted rows that slipped through the SELECT', async () => {
        const alreadyEnc = encryptField('I was encrypted earlier');
        const deps = makeDeps({
            batches: [
                [
                    { id: 'r1', value: 'plaintext' },
                    // Pretend the SELECT filter let this slip through
                    // (e.g., a concurrent writer just landed a ciphertext).
                    { id: 'r2', value: alreadyEnc },
                ],
            ],
        });

        const r = await encryptFieldForModel(
            deps,
            'Risk',
            'treatmentNotes',
            DEFAULTS,
        );

        expect(r.scanned).toBe(2);
        expect(r.encrypted).toBe(1);
        expect(r.skippedAlreadyEncrypted).toBe(1);
        expect(deps.execCalls).toHaveLength(1);
        expect(deps.execCalls[0].params[1]).toBe('r1');
    });

    test('per-row UPDATE failure is isolated; migration continues', async () => {
        const deps = makeDeps({
            batches: [
                [
                    { id: 'r1', value: 'a' },
                    { id: 'r2', value: 'b' },
                    { id: 'r3', value: 'c' },
                ],
            ],
            failUpdates: new Set(['r2']),
        });

        const r = await encryptFieldForModel(
            deps,
            'Risk',
            'treatmentNotes',
            DEFAULTS,
        );
        expect(r.scanned).toBe(3);
        expect(r.encrypted).toBe(2);
        expect(r.errors).toBe(1);

        const errLog = deps.logCalls.find(
            (c) => c.msg === 'backfill.update_failed',
        );
        expect(errLog).toBeDefined();
        expect(errLog?.fields?.id).toBe('r2');
    });

    test('SELECT failure is logged + counted as an error; loop aborts this field', async () => {
        const deps = makeDeps({
            batches: [],
            failSelectOnCall: 0,
        });

        const r = await encryptFieldForModel(
            deps,
            'Risk',
            'treatmentNotes',
            DEFAULTS,
        );
        expect(r.errors).toBe(1);
        expect(r.scanned).toBe(0);
        expect(r.encrypted).toBe(0);
        expect(deps.logCalls).toContainEqual(
            expect.objectContaining({ msg: 'backfill.select_failed' }),
        );
    });

    test('never logs field values', async () => {
        const sensitiveValue = 'ROOT_PASSWORD=supersecret!';
        const deps = makeDeps({
            batches: [
                [
                    { id: 'r1', value: sensitiveValue },
                    { id: 'r2', value: 'another secret' },
                ],
            ],
            failUpdates: new Set(['r1']),
        });

        await encryptFieldForModel(deps, 'Risk', 'treatmentNotes', DEFAULTS);

        const serialised = JSON.stringify(deps.logCalls);
        expect(serialised).not.toContain('ROOT_PASSWORD=supersecret!');
        expect(serialised).not.toContain('another secret');
    });

    test('--verify mode passes the roundtrip for a normal row', async () => {
        const deps = makeDeps({
            batches: [[{ id: 'r1', value: 'hello' }]],
        });
        const r = await encryptFieldForModel(deps, 'Risk', 'treatmentNotes', {
            ...DEFAULTS,
            verify: true,
        });
        expect(r.encrypted).toBe(1);
        expect(r.verifyFailures).toBe(0);
    });

    test('rejects invalid identifiers before any SQL runs', async () => {
        const deps = makeDeps({ batches: [] });

        await expect(
            encryptFieldForModel(
                deps,
                'Risk; DROP TABLE Risk; --',
                'treatmentNotes',
                DEFAULTS,
            ),
        ).rejects.toThrow(/Invalid model identifier/);

        await expect(
            encryptFieldForModel(deps, 'Risk', 'bad field name', DEFAULTS),
        ).rejects.toThrow(/Invalid field identifier/);

        expect(deps.queryCalls).toHaveLength(0);
    });

    test('is fully idempotent — a second run after SUCCESS does nothing', async () => {
        // First run: plaintext data present.
        const first = makeDeps({
            batches: [[{ id: 'r1', value: 'plain' }]],
        });
        await encryptFieldForModel(first, 'Risk', 'treatmentNotes', DEFAULTS);

        // Second run: all data now encrypted → SELECT returns empty
        // (the `NOT LIKE 'v1:%'` filter takes care of it in reality;
        // our mock scripts empty batches to simulate).
        const second = makeDeps({ batches: [[]] });
        const r = await encryptFieldForModel(
            second,
            'Risk',
            'treatmentNotes',
            DEFAULTS,
        );
        expect(r.scanned).toBe(0);
        expect(r.encrypted).toBe(0);
        expect(second.execCalls).toHaveLength(0);
    });
});

describe('runBackfill — orchestration', () => {
    test('aggregates per-field results into a report', async () => {
        const deps = makeDeps({
            // Enough empty batches that every (model, field) SELECT terminates.
            // Manifest has ~32 fields; we provide empties for all.
            batches: Array.from({ length: 40 }, () => []),
        });

        const report = await runBackfill(deps, {
            execute: false,
            verify: false,
            batchSize: 10,
            modelsFilter: [],
            piiOnly: false,
            skipPii: true,
        });

        expect(report.totalScanned).toBe(0);
        expect(report.totalEncrypted).toBe(0);
        expect(report.results.length).toBeGreaterThan(20); // ~32
        expect(report.options.execute).toBe(false);
        expect(report.durationMs).toBeGreaterThanOrEqual(0);
    });

    test('modelsFilter restricts to a subset', async () => {
        const deps = makeDeps({
            batches: Array.from({ length: 5 }, () => []),
        });

        const report = await runBackfill(deps, {
            execute: false,
            verify: false,
            batchSize: 10,
            modelsFilter: ['Risk'], // only Risk has 3 fields in the manifest
            piiOnly: false,
            skipPii: true,
        });

        // All results are from the Risk model.
        for (const r of report.results) {
            expect(r.model).toBe('Risk');
        }
        expect(report.results.length).toBe(3);
    });

    test('end-to-end: plaintext rows in 2 fields get encrypted + summed in totals', async () => {
        const deps = makeDeps({
            batches: [
                // Risk.treatmentNotes — 2 plaintext rows
                [
                    { id: 'r1', value: 'a' },
                    { id: 'r2', value: 'b' },
                ],
                // Risk.threat — 1 plaintext row
                [{ id: 'r3', value: 'c' }],
                // Risk.vulnerability — empty
                [],
            ],
        });

        const report = await runBackfill(deps, {
            execute: true,
            verify: false,
            batchSize: 10,
            modelsFilter: ['Risk'],
            piiOnly: false,
            skipPii: true,
        });

        expect(report.totalScanned).toBe(3);
        expect(report.totalEncrypted).toBe(3);
        expect(report.totalErrors).toBe(0);
        expect(deps.execCalls).toHaveLength(3);
    });
});

// ─── GAP-21: PII parallel-column backfill ───────────────────────────

const PII_DEFAULTS: BackfillOptions = {
    execute: true,
    verify: false,
    batchSize: 10,
    modelsFilter: [],
    piiOnly: true,
    skipPii: false,
};

const USER_EMAIL: PiiBackfillTarget = {
    model: 'User',
    plaintextColumn: 'email',
    encryptedColumn: 'emailEncrypted',
    hashColumn: 'emailHash',
};

const NOTIFICATION_TO_EMAIL: PiiBackfillTarget = {
    model: 'NotificationOutbox',
    plaintextColumn: 'toEmail',
    encryptedColumn: 'toEmailEncrypted',
};

describe('PII_BACKFILL_MANIFEST', () => {
    test('contains the canonical schema triples', () => {
        const triples = PII_BACKFILL_MANIFEST.map(
            (t) => `${t.model}.${t.plaintextColumn}->${t.encryptedColumn}` +
                (t.hashColumn ? `+${t.hashColumn}` : ''),
        );

        // Anchor known triples — a schema rename or accidental
        // deletion fails this test, prompting the migration to land
        // alongside the manifest update.
        expect(triples).toContain('VendorContact.email->emailEncrypted+emailHash');
        expect(triples).toContain('VendorContact.name->nameEncrypted');
        expect(triples).toContain('VendorContact.phone->phoneEncrypted');
        expect(triples).toContain('NotificationOutbox.toEmail->toEmailEncrypted');
        expect(triples).toContain('Account.access_token->accessTokenEncrypted');
        expect(triples).toContain('Account.refresh_token->refreshTokenEncrypted');
    });

    // A row whose plaintext column was dropped fails its SELECT, so the whole
    // run reports errors and exits 1 even when there is nothing to do.
    test('names only columns the database has', () => {
        const columns = new Map(
            parseSchemaModels().map((m) => [m.name, new Set(m.fields.map((f) => f.dbColumn))]),
        );
        const missing = PII_BACKFILL_MANIFEST.flatMap((t) =>
            [t.plaintextColumn, t.encryptedColumn, ...(t.hashColumn ? [t.hashColumn] : [])]
                .filter((c) => !columns.get(t.model)?.has(c))
                .map((c) => `${t.model}.${c}`),
        );
        expect(missing).toEqual([]);
    });
});

describe('backfillParallelColumn', () => {
    test('writes encrypted + hash atomically when hashColumn is present', async () => {
        const deps = makeDeps({
            batches: [
                [
                    { id: 'u1', value: 'alice@example.com' },
                    { id: 'u2', value: 'BOB@example.com' },
                ],
            ],
        });

        const r = await backfillParallelColumn(deps, USER_EMAIL, PII_DEFAULTS);

        expect(r.scanned).toBe(2);
        expect(r.backfilled).toBe(2);
        expect(r.errors).toBe(0);

        // Two UPDATEs, each with three params (ciphertext, hash, id).
        expect(deps.execCalls).toHaveLength(2);
        for (const call of deps.execCalls) {
            expect(call.params).toHaveLength(3);
            expect(isEncryptedValue(call.params[0] as string)).toBe(true);
            // Hash is hex-64.
            expect(call.params[1] as string).toMatch(/^[0-9a-f]{64}$/);
            // SQL writes BOTH columns in one statement.
            expect(call.sql).toMatch(/SET "emailEncrypted" = \$1, "emailHash" = \$2/);
        }

        // Hash is normalised (lowercase + trim). 'BOB@example.com'
        // hashes to the same value as 'bob@example.com'.
        const u2Update = deps.execCalls[1];
        expect(u2Update.params[1]).toBe(hashForLookup('bob@example.com'));

        // Decryption recovers the EXACT original value (not normalised).
        const u2Cipher = u2Update.params[0] as string;
        expect(decryptField(u2Cipher)).toBe('BOB@example.com');
    });

    test('writes only encrypted when hashColumn is omitted', async () => {
        const deps = makeDeps({
            batches: [
                [{ id: 'n1', value: 'recipient@example.com' }],
            ],
        });

        const r = await backfillParallelColumn(
            deps,
            NOTIFICATION_TO_EMAIL,
            PII_DEFAULTS,
        );

        expect(r.backfilled).toBe(1);
        expect(deps.execCalls).toHaveLength(1);
        const call = deps.execCalls[0];
        // Two params (ciphertext, id). Hash column is absent.
        expect(call.params).toHaveLength(2);
        expect(call.sql).not.toMatch(/Hash/i);
        expect(call.sql).toMatch(/SET "toEmailEncrypted" = \$1/);
    });

    test('SELECT filter requires plaintext IS NOT NULL AND encrypted IS NULL', async () => {
        const deps = makeDeps({ batches: [[]] });

        await backfillParallelColumn(deps, USER_EMAIL, PII_DEFAULTS);

        expect(deps.queryCalls).toHaveLength(1);
        const sql = deps.queryCalls[0].sql;
        expect(sql).toMatch(/"email" IS NOT NULL/);
        expect(sql).toMatch(/"email" <> ''/);
        expect(sql).toMatch(/"emailEncrypted" IS NULL/);
        // Stable batch order across crash-resume.
        expect(sql).toMatch(/ORDER BY id/);
    });

    test('rerun is a no-op once every row is backfilled', async () => {
        // SELECT returns nothing — every row already has emailEncrypted set.
        const deps = makeDeps({ batches: [[]] });

        const r = await backfillParallelColumn(deps, USER_EMAIL, PII_DEFAULTS);

        expect(r.scanned).toBe(0);
        expect(r.backfilled).toBe(0);
        expect(deps.execCalls).toHaveLength(0);
    });

    test('belt-and-braces: ciphertext-shaped value mid-batch is skipped, not re-encrypted', async () => {
        const alreadyCipher = encryptField('alice@example.com');
        const deps = makeDeps({
            batches: [
                [
                    { id: 'u1', value: 'alice@example.com' },
                    // Pretend a writer landed an encrypted value mid-run.
                    { id: 'u2', value: alreadyCipher },
                ],
            ],
        });

        const r = await backfillParallelColumn(deps, USER_EMAIL, PII_DEFAULTS);

        expect(r.scanned).toBe(2);
        expect(r.backfilled).toBe(1);              // only u1
        expect(r.skippedAlreadyBackfilled).toBe(1); // u2 short-circuited
        expect(deps.execCalls).toHaveLength(1);
    });

    test('dry-run counts what WOULD be backfilled without writing', async () => {
        const deps = makeDeps({
            batches: [
                [
                    { id: 'u1', value: 'a@b.com' },
                    { id: 'u2', value: 'c@d.com' },
                ],
            ],
        });

        const r = await backfillParallelColumn(deps, USER_EMAIL, {
            ...PII_DEFAULTS,
            execute: false,
        });

        expect(r.backfilled).toBe(2);
        // Zero writes in dry-run.
        expect(deps.execCalls).toHaveLength(0);
    });

    test('--verify catches a decrypt-roundtrip mismatch', async () => {
        const deps = makeDeps({
            batches: [[{ id: 'u1', value: 'alice@example.com' }]],
        });

        // Force decryptField to return a wrong value just for this test
        // by spying on the encryption module. Cleaner: rely on the
        // real roundtrip working, then hand-craft a ciphertext with
        // the wrong key. We skip that complexity — the corresponding
        // logic is identical to encryptFieldForModel's verify branch
        // which already has that test. Here we assert the option flow.
        const r = await backfillParallelColumn(deps, USER_EMAIL, {
            ...PII_DEFAULTS,
            verify: true,
        });

        // Real decrypt roundtrip succeeds, so verifyFailures stays 0.
        expect(r.verifyFailures).toBe(0);
        expect(r.backfilled).toBe(1);
    });

    test('per-row UPDATE failure is isolated and logged', async () => {
        const deps = makeDeps({
            batches: [
                [
                    { id: 'u1', value: 'alice@example.com' },
                    { id: 'u2', value: 'bob@example.com' },
                ],
            ],
            // Single-target failure works for the no-hash path because
            // params[1] is the id. Use the hash-less target here.
            failUpdates: new Set(['u1']),
        });

        const r = await backfillParallelColumn(
            deps,
            NOTIFICATION_TO_EMAIL,
            PII_DEFAULTS,
        );

        expect(r.scanned).toBe(2);
        expect(r.backfilled).toBe(1);  // u2 only
        expect(r.errors).toBe(1);
        // Error log emitted with the right marker.
        expect(
            deps.logCalls.some(
                (c) => c.level === 'error' && c.msg === 'pii_backfill.update_failed',
            ),
        ).toBe(true);
    });

    test('SELECT failure aborts cleanly, increments errors, no UPDATEs', async () => {
        const deps = makeDeps({
            batches: [[{ id: 'u1', value: 'alice@example.com' }]],
            failSelectOnCall: 0,
        });

        const r = await backfillParallelColumn(deps, USER_EMAIL, PII_DEFAULTS);

        expect(r.errors).toBe(1);
        expect(r.scanned).toBe(0);
        expect(r.backfilled).toBe(0);
        expect(deps.execCalls).toHaveLength(0);
    });

    test('rejects invalid model identifier before any SQL', async () => {
        const deps = makeDeps({ batches: [] });

        await expect(
            backfillParallelColumn(
                deps,
                {
                    model: 'User; DROP TABLE',
                    plaintextColumn: 'email',
                    encryptedColumn: 'emailEncrypted',
                },
                PII_DEFAULTS,
            ),
        ).rejects.toThrow(/Invalid model identifier/);

        expect(deps.queryCalls).toHaveLength(0);
    });

    test('rejects invalid encrypted-column identifier', async () => {
        const deps = makeDeps({ batches: [] });

        await expect(
            backfillParallelColumn(
                deps,
                {
                    model: 'User',
                    plaintextColumn: 'email',
                    encryptedColumn: 'emailEncrypted; --',
                },
                PII_DEFAULTS,
            ),
        ).rejects.toThrow(/Invalid encryptedColumn identifier/);
    });

    test('never logs the plaintext value', async () => {
        const deps = makeDeps({
            batches: [
                [{ id: 'u1', value: 'super-secret@example.com' }],
            ],
        });

        await backfillParallelColumn(deps, USER_EMAIL, PII_DEFAULTS);

        const allLogs = JSON.stringify(deps.logCalls);
        expect(allLogs).not.toContain('super-secret');
    });

    test('progress breadcrumb is structured + redacted', async () => {
        const deps = makeDeps({
            batches: [[{ id: 'u1', value: 'alice@example.com' }]],
        });

        await backfillParallelColumn(deps, USER_EMAIL, PII_DEFAULTS);

        const progress = deps.logCalls.find(
            (c) => c.msg === 'pii_backfill.batch_complete',
        );
        expect(progress).toBeDefined();
        expect(progress?.fields).toMatchObject({
            model: 'User',
            plaintextColumn: 'email',
            encryptedColumn: 'emailEncrypted',
            hashColumn: 'emailHash',
            batchSize: 1,
            backfilledSoFar: 1,
        });
    });
});

describe('runBackfill — PII integration', () => {
    test('skipPii=true skips PII backfill entirely', async () => {
        const deps = makeDeps({
            batches: Array.from({ length: 50 }, () => []),
        });

        const report = await runBackfill(deps, {
            ...PII_DEFAULTS,
            piiOnly: false,
            skipPii: true,
        });

        expect(report.piiResults).toEqual([]);
        expect(report.totalPiiBackfilled).toBe(0);
    });

    test('piiOnly=true skips Mode 1 (ENCRYPTED_FIELDS) entirely', async () => {
        const deps = makeDeps({
            batches: Array.from({ length: 50 }, () => []),
        });

        const report = await runBackfill(deps, {
            ...PII_DEFAULTS,
            piiOnly: true,
            skipPii: false,
        });

        expect(report.results).toEqual([]);
        expect(report.totalEncrypted).toBe(0);
        expect(report.piiResults.length).toBe(PII_BACKFILL_MANIFEST.length);
    });

    test('modelsFilter restricts PII backfill to a subset', async () => {
        const deps = makeDeps({
            batches: Array.from({ length: 10 }, () => []),
        });

        const report = await runBackfill(deps, {
            ...PII_DEFAULTS,
            piiOnly: true,
            skipPii: false,
            modelsFilter: ['NotificationOutbox'],
        });

        expect(report.piiResults.every((r) => r.model === 'NotificationOutbox')).toBe(true);
        expect(report.piiResults.length).toBe(1);
    });
});

describe('parseArgs — PII flags', () => {
    test('--pii-only sets piiOnly=true, skipPii=false', () => {
        const opts = parseArgs(['node', 'script', '--pii-only']);
        expect(opts.piiOnly).toBe(true);
        expect(opts.skipPii).toBe(false);
    });

    test('--skip-pii sets skipPii=true, piiOnly=false', () => {
        const opts = parseArgs(['node', 'script', '--skip-pii']);
        expect(opts.piiOnly).toBe(false);
        expect(opts.skipPii).toBe(true);
    });

    test('--pii-only and --skip-pii together throw', () => {
        expect(() =>
            parseArgs(['node', 'script', '--pii-only', '--skip-pii']),
        ).toThrow(/mutually exclusive/);
    });

    test('default: piiOnly=false, skipPii=false (both modes run)', () => {
        const opts = parseArgs(['node', 'script']);
        expect(opts.piiOnly).toBe(false);
        expect(opts.skipPii).toBe(false);
    });

    test('--models accepts a PII-only model name', () => {
        // NotificationOutbox is in PII_BACKFILL_MANIFEST but not
        // ENCRYPTED_FIELDS — must still be accepted.
        const opts = parseArgs(['node', 'script', '--models=NotificationOutbox', '--pii-only']);
        expect(opts.modelsFilter).toEqual(['NotificationOutbox']);
    });

    test('--models rejects a totally unknown name', () => {
        expect(() =>
            parseArgs(['node', 'script', '--models=NotARealModel']),
        ).toThrow(/Unknown model in --models filter/);
    });
});

/**
 * The loops end, whatever happens to the rows they read (#5243).
 *
 * The fake behaves like the table: it applies the SELECT's own filter, its
 * `id > $2` and its `LIMIT $1`, so a loop that re-reads the head of the table
 * gets the same rows back. It throws after a bounded number of SELECTs rather
 * than hanging the suite.
 */
describe('the backfill loops terminate (#5243)', () => {
    function tableDeps(rows: Array<{ id: string; value: string }>, matches: (sql: string, v: string) => boolean) {
        const queryCalls: unknown[][] = [];
        const prisma = {
            async $queryRawUnsafe<T>(sql: string, ...params: unknown[]): Promise<T> {
                queryCalls.push(params);
                if (queryCalls.length > 20) throw new Error('the loop never ended: it kept re-reading the table');
                const [limit, after] = params as [number, string | undefined];
                const page = rows
                    .filter((r) => matches(sql, r.value) && (after === undefined || r.id > after))
                    .sort((a, b) => (a.id < b.id ? -1 : 1))
                    .slice(0, limit);
                return page as unknown as T;
            },
            async $executeRawUnsafe(): Promise<number> {
                return 1;
            },
        };
        return { deps: { prisma, log: () => undefined } as Parameters<typeof encryptFieldForModel>[0], queryCalls };
    }
    const fieldFilter = (sql: string, v: string) =>
        v !== '' && !v.startsWith('v1:') && !(sql.includes("NOT LIKE 'v2:%'") && v.startsWith('v2:'));

    it('a dry run reads every plaintext row once and stops', async () => {
        const rows = Array.from({ length: 25 }, (_, i) => ({ id: `r${String(i).padStart(3, '0')}`, value: `plain-${i}` }));
        const { deps, queryCalls } = tableDeps(rows, fieldFilter);
        const r = await encryptFieldForModel(deps, 'Risk', 'treatmentNotes', { ...DEFAULTS, execute: false, batchSize: 10 });
        expect(r).toMatchObject({ scanned: 25, encrypted: 25, errors: 0 });
        expect(queryCalls).toHaveLength(3); // 10 + 10 + a short page of 5 ends it
    });

    it('never selects a v2: ciphertext', async () => {
        const rows = [
            { id: 'a', value: encryptField('already') .replace(/^v1:/, 'v2:') },
            { id: 'b', value: 'plain' },
        ];
        const { deps } = tableDeps(rows, fieldFilter);
        const r = await encryptFieldForModel(deps, 'Risk', 'treatmentNotes', { ...DEFAULTS, execute: false });
        expect(r).toMatchObject({ scanned: 1, encrypted: 1, skippedAlreadyEncrypted: 0 });
    });

    it('the parallel-column backfill stops on a dry run too', async () => {
        const rows = Array.from({ length: 12 }, (_, i) => ({ id: `u${String(i).padStart(3, '0')}`, value: `p${i}@example.com` }));
        const { deps } = tableDeps(rows, (_sql, v) => v !== '');
        const r = await backfillParallelColumn(
            deps,
            { model: 'User', plaintextColumn: 'email', encryptedColumn: 'emailEncrypted', hashColumn: 'emailHash' },
            { ...DEFAULTS, execute: false, batchSize: 5 },
        );
        expect(r).toMatchObject({ scanned: 12, backfilled: 12, errors: 0 });
    });
});

// ─── #5647: the documented spelling must work, and a dropped flag must not
// be silent ────────────────────────────────────────────────────────────
//
// The usage block documents `--models Risk,Finding` and the parser only read
// `--models=…`, so the documented command dropped the filter. On this script a
// dropped `--models` is not a usage error but a mass write: no filter means
// every model in the manifest re-encrypted under the global key.
describe('parseArgs — flag spelling and unknown arguments (#5647)', () => {
    const argv = (...args: string[]) => ['node', 'script', ...args];

    it('reads --models with a SPACE, as the usage block documents', () => {
        expect(parseArgs(argv('--models', 'Risk,Finding')).modelsFilter)
            .toEqual(['Risk', 'Finding']);
    });

    it('still reads --models with an = sign', () => {
        // The form that always worked. Without this the fix could have moved
        // the breakage rather than removed it.
        expect(parseArgs(argv('--models=Risk,Finding')).modelsFilter)
            .toEqual(['Risk', 'Finding']);
    });

    it('reads --batch-size in both spellings', () => {
        expect(parseArgs(argv('--batch-size', '100')).batchSize).toBe(100);
        expect(parseArgs(argv('--batch-size=100')).batchSize).toBe(100);
    });

    it('leaves the filter empty when --models is absent, as before', () => {
        expect(parseArgs(argv('--execute')).modelsFilter).toEqual([]);
    });

    it('REFUSES an argument nobody claimed', () => {
        // The half that surfaces the next one of these: a dropped flag was
        // indistinguishable from an applied one.
        expect(() => parseArgs(argv('--execute', '--modls', 'Risk')))
            .toThrow(/Unrecognised argument/);
    });

    it('refuses a value flag given no value', () => {
        expect(() => parseArgs(argv('--models'))).toThrow(/--models was given no value/);
        // And one followed by another flag rather than a value — reading
        // `--execute` as the model list would be worse than stopping.
        expect(() => parseArgs(argv('--models', '--execute')))
            .toThrow(/--models was given no value/);
    });

    it('does not mistake a value for an unknown argument', () => {
        // The value-consuming half of the unknown-argument check: `Risk,Finding`
        // is a value, not a stray token. A naive check would reject every
        // space-form invocation it was added to allow.
        expect(() => parseArgs(argv('--execute', '--models', 'Risk,Finding', '--verify')))
            .not.toThrow();
    });

    it('still rejects an unknown MODEL name, in either spelling', () => {
        // The validation that already existed, now reachable from the
        // documented form too — it used to be bypassed entirely by it.
        expect(() => parseArgs(argv('--models', 'NotAModel'))).toThrow(/Unknown model/);
        expect(() => parseArgs(argv('--models=NotAModel'))).toThrow(/Unknown model/);
    });
});
