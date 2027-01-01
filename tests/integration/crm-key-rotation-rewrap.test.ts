/**
 * The master-key rotation re-wraps every CRM ciphertext, frozen rows included.
 *
 * `runKeyRotation` (src/app-layer/jobs/key-rotation.ts) decrypts each `v1:`
 * value under the previous master key and seals it again under the current one
 * with `encryptField`, which writes `v1:` AGAIN, through a raw
 *     UPDATE … SET "<field>" = $1 WHERE id = $2 AND "<field>" = $3
 * The CRM write-once and freeze triggers admitted an encrypted column change
 * only into `v2:` (the tenant-DEK sweep's shape), and `crm_import_row_guard`
 * refused every change to a COMMITTED row, so every CRM row still under the
 * master key counted as a rotation error and stayed under the old key, and the
 * runbook's last step (retiring `DATA_ENCRYPTION_KEY_PREVIOUS`) would then have
 * made it unreadable. Migration 20261222180000_crm_admit_master_key_rewrap
 * admits the `v1:` → `v1:` re-wrap and nothing else.
 *
 * This runs the REAL rotation across a real key swap, as
 * `integration-secret-kek-rotation.test.ts` does: seal under key A, make B the
 * primary with A as the previous key, rotate, retire A, read every value back.
 *
 * The population is every CRM model in `ENCRYPTED_FIELDS`, read from the
 * manifest rather than listed here, so a CRM model added to the manifest is
 * swept by this test the day it is added; each row is seeded in the state its
 * trigger freezes (a committed import row, an accepted quote decision, an
 * answered invoice attempt), because that is where the refusal lived.
 *
 * Rows are inserted with `session_replication_role = 'replica'`, which skips the
 * INSERT guards and foreign keys (not the CHECKs, which the seeds satisfy): the
 * property under test is the UPDATE triggers, and the reset role puts every
 * trigger back before the rotation runs.
 */
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { createTenantWithDek, _resetTenantDekCache } from '@/lib/security/tenant-key-manager';
import { decryptField, encryptField, hashForLookup, _resetKeyCache } from '@/lib/security/encryption';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';

const d = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

// Throwaway key material for a test database; never a real key.
const KEY_A = 'crm-rewrap-rotation-test-key-a-0000000000000000000'; // pragma: allowlist secret
const KEY_B = 'crm-rewrap-rotation-test-key-b-1111111111111111111'; // pragma: allowlist secret

const HEX = 'ab'.repeat(32);
const NOW = new Date('2026-12-22T10:00:00.000Z').toISOString();

/**
 * The state each table is seeded in: the frozen one where the table has one,
 * and whatever its CHECKs require. A column not named here is NULL when
 * nullable, its default when it has one, and a filler of its type otherwise.
 */
const SEED: Record<string, Record<string, string | null>> = {
    CrmPerson: {},
    CrmLead: { status: 'NEW' },
    CrmTimelineEvent: { accountId: 'crm-rewrap-account' },
    CrmImportRow: {
        status: 'COMMITTED',
        plan: 'CREATE',
        rowKey: 'ext:crm-rewrap',
        committedAt: NOW,
        lineNumber: '2',
    },
    CrmStageChange: { kind: 'CREATED', commandId: 'crm-rewrap-cmd', toVersion: '1' },
    CrmPrivateNote: {},
    CrmQuoteDecision: {
        action: 'ACCEPT',
        fromStatus: 'PRESENTED',
        toStatus: 'ACCEPTED',
        acceptanceMethod: 'EMAIL',
        customerAcceptedAt: NOW,
        contentHash: HEX,
        decisionNumber: '1',
    },
    CrmQuotePresentation: { channel: 'EMAIL', contentHash: HEX },
    CrmInvoiceIntentEvent: {
        kind: 'OFFERED',
        toStatus: 'QUEUED',
        toVersion: '1',
        commandFingerprint: HEX,
    },
    CrmInvoiceLink: {
        linkSource: 'MANUAL',
        state: 'EFFECTIVE',
        commandFingerprint: HEX,
    },
    CrmInvoiceAttempt: {
        state: 'RESOLVED_NOT_ISSUED',
        attemptNumber: '1',
        version: '1',
        contractVersion: 'crm-invoice-issue/1',
        requestHash: HEX,
        attemptReference: 'inflect:crmrewrap',
        commandFingerprint: HEX,
        answeredAt: NOW,
        resolvedAt: NOW,
        resolvedByUserId: 'crm-rewrap-user',
        resolutionReasonCode: 'OTHER',
        bookCheckedAt: NOW,
        resolveCommandId: 'crm-rewrap-resolve',
        resolveCommandFingerprint: HEX,
    },
    CrmInvoiceBalanceObservation: {
        observationSource: 'FINANCE_CHECK',
        currency: 'EUR',
        commandFingerprint: HEX,
        amountMinor: '100',
        unpaidMinor: '0',
        sourceTimestamp: NOW,
    },
    CrmInvoiceStatusFact: {
        factKind: 'DELIVERED',
        factCode: 'OTHER',
        occurredAt: NOW,
        commandFingerprint: HEX,
    },
    CrmInvoiceErpNotice: {
        issueDay: '2026-12-22',
        currency: 'EUR',
        grossMinor: '100',
        contentDigest: HEX,
        intentStatus: 'ISSUING',
        settleCode: 'OTHER',
        settledAt: NOW,
        settledByUserId: 'crm-rewrap-user',
        settleCommandId: 'crm-rewrap-settle',
        settleCommandFingerprint: HEX,
    },
    CrmSalesOrderEvent: {
        kind: 'CREATED',
        toStatus: 'DRAFT',
        toVersion: '1',
        commandFingerprint: HEX,
    },
    CrmDeliveryNote: {
        noteNumber: '1',
        contentHash: HEX,
        sha256: HEX,
        sizeBytes: '1',
        commandId: 'crm-rewrap-cmd',
        commandFingerprint: HEX,
    },
    CrmChannelConnection: {
        kind: 'MAILBOX',
        connectionLabel: 'rewrap',
        connectionLabelKey: 'rewrap',
        channelAddressHash: HEX,
        assigneeUserIds: '{}',
        version: '1',
    },
    CrmMailThread: {
        providerThreadId: 'crm-rewrap-thread',
        visibility: 'SHARED',
        status: 'OPEN',
        firstMessageAt: NOW,
        lastMessageAt: NOW,
        version: '1',
    },
    CrmMailMessage: { providerMessageId: 'crm-rewrap-message' },
    CrmMailReply: {
        status: 'QUEUED',
        commandId: 'crm-rewrap-cmd',
        commandFingerprint: HEX,
        replyRecipientHash: HEX,
        version: '1',
    },
    CrmCampaignRevision: {
        revisionNumber: '1',
        mergeVersion: 'crm-campaign-merge/1',
        contentHash: HEX,
    },
};

/**
 * The columns each trigger the migration replaced freezes, read off its body:
 * a change to one of them that is not a re-wrap must still be refused.
 */
const FROZEN: Record<string, readonly string[]> = {
    CrmTimelineEvent: ['body'],
    CrmStageChange: ['moveNote'],
    CrmQuoteDecision: ['decisionNote', 'signatoryName', 'acceptanceReference'],
    CrmQuotePresentation: ['presentedToName', 'presentationNote'],
    CrmInvoiceAttempt: ['attemptNote'],
    CrmInvoiceIntentEvent: ['intentNote'],
    CrmInvoiceLink: ['linkNote'],
    CrmInvoiceBalanceObservation: ['observationNote'],
    CrmInvoiceStatusFact: ['factNote'],
    CrmInvoiceErpNotice: ['settleNote'],
    CrmMailMessage: ['senderAddress', 'recipientAddresses', 'messageSubject', 'messageBody'],
    CrmMailThread: ['threadSubject'],
    CrmMailReply: ['replyRecipient', 'replySubject', 'replyBody'],
    CrmChannelConnection: ['channelAddress', 'grantToken'],
    CrmCampaignRevision: ['revisionSubjectBg', 'revisionSubjectEn', 'revisionBodyBg', 'revisionBodyEn'],
    CrmSalesOrderEvent: ['orderNote'],
    CrmDeliveryNote: ['deliverToAddress', 'deliveryFieldValues'],
    CrmImportRow: ['stagedCells'],
};

/** Every CRM model in the manifest, and its encrypted columns. */
const POPULATION = Object.entries(ENCRYPTED_FIELDS).filter(([model]) => model.startsWith('Crm'));

/** A refusal raised by the CRM trigger (every one names a `CRM_` code), not a CHECK. */
const REFUSED_BY_ITS_TRIGGER = /CRM_[A-Z_]+/;

const plaintextOf = (model: string, field: string) => `crm-rewrap ${model}.${field}`;

interface Column {
    column_name: string;
    is_nullable: 'YES' | 'NO';
    column_default: string | null;
    data_type: string;
    udt_name: string;
}

function castOf(c: Column): string {
    if (c.data_type === 'ARRAY') return `::"${c.udt_name.slice(1)}"[]`;
    return `::"${c.udt_name}"`;
}

function fillerOf(c: Column, n: number): { value: string | null; sql?: string } {
    if (c.data_type === 'USER-DEFINED') return { value: null, sql: `(enum_range(NULL::"${c.udt_name}"))[1]` };
    if (c.data_type === 'ARRAY') return { value: '{}' };
    if (/^(int[248]|numeric|float[48])$/.test(c.udt_name)) return { value: '1' };
    if (c.udt_name === 'bool') return { value: 'false' };
    if (/^(timestamp|timestamptz|date)$/.test(c.udt_name)) return { value: NOW };
    if (/^jsonb?$/.test(c.udt_name)) return { value: '{}' };
    return { value: `crm-rewrap-${n}` };
}

d('CRM ciphertexts survive a master-key rotation', () => {
    const prisma: PrismaClient = prismaTestClient();
    const saved = {
        primary: process.env.DATA_ENCRYPTION_KEY,
        previous: process.env.DATA_ENCRYPTION_KEY_PREVIOUS,
        lookup: process.env.LOOKUP_HASH_KEY,
    };
    let tenantId = '';
    let userId = '';
    const rowIds = new Map<string, string>();
    const sealed = new Map<string, string>();

    function useKeys(primary: string, previous?: string) {
        process.env.DATA_ENCRYPTION_KEY = primary;
        if (previous) process.env.DATA_ENCRYPTION_KEY_PREVIOUS = previous;
        else delete process.env.DATA_ENCRYPTION_KEY_PREVIOUS;
        _resetKeyCache();
        _resetTenantDekCache();
    }

    function restore(name: 'DATA_ENCRYPTION_KEY' | 'DATA_ENCRYPTION_KEY_PREVIOUS' | 'LOOKUP_HASH_KEY', value: string | undefined) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }

    async function stored(model: string, field: string): Promise<string | null> {
        const rows = (await prisma.$queryRawUnsafe(
            `SELECT "${field}" AS v FROM "${model}" WHERE id = $1`,
            rowIds.get(model),
        )) as Array<{ v: string | null }>;
        return rows[0]?.v ?? null;
    }

    /** One row of `model`, its encrypted columns sealed under the current key. */
    async function seed(model: string, fields: readonly string[]): Promise<void> {
        const columns = (await prisma.$queryRawUnsafe(
            `SELECT column_name, is_nullable, column_default, data_type, udt_name
               FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = $1
              ORDER BY ordinal_position`,
            model,
        )) as Column[];
        expect(columns.length).toBeGreaterThan(0);

        const id = `crm-rewrap-${model}`;
        const given: Record<string, string | null> = {
            id,
            tenantId,
            ...(SEED[model] ?? {}),
        };
        for (const field of fields) {
            const ciphertext = encryptField(plaintextOf(model, field));
            given[field] = ciphertext;
            sealed.set(`${model}.${field}`, ciphertext);
        }

        const names: string[] = [];
        const exprs: string[] = [];
        const params: Array<string | null> = [];
        let n = 0;
        for (const c of columns) {
            n++;
            let value: string | null;
            let sql: string | undefined;
            if (c.column_name in given) {
                value = given[c.column_name];
            } else if (c.is_nullable === 'YES' || c.column_default !== null) {
                continue;
            } else if (/Hash$/.test(c.column_name)) {
                // A keyed lookup hash beside an address: any value of its shape.
                value = hashForLookup(`crm-rewrap-${model}-${c.column_name}`);
            } else {
                ({ value, sql } = fillerOf(c, n));
            }
            names.push(`"${c.column_name}"`);
            if (sql) {
                exprs.push(sql);
            } else {
                params.push(value);
                exprs.push(`$${params.length}${castOf(c)}`);
            }
        }
        // A hash column that pairs with a seeded address (`emailHash` beside
        // `emailAddress`) is nullable and skipped above, but the CHECK wants it.
        for (const c of columns) {
            const partner = c.column_name.replace(/Hash$/, '');
            const pairs = c.column_name.endsWith('Hash')
                && !names.includes(`"${c.column_name}"`)
                && fields.some((f) => f.startsWith(partner));
            if (pairs) {
                names.push(`"${c.column_name}"`);
                params.push(hashForLookup(`crm-rewrap-${model}-${c.column_name}`));
                exprs.push(`$${params.length}${castOf(c)}`);
            }
        }

        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(
                `INSERT INTO "${model}" (${names.join(',')}) VALUES (${exprs.join(',')})`,
                ...params,
            );
        });
        rowIds.set(model, id);
    }

    async function cleanup() {
        if (!tenantId) return;
        await prisma.$transaction(async (tx) => {
            // Triggers off for teardown only: these tables are write-once and
            // refuse DELETE, and a probe row must not outlive its run.
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const [model] of POPULATION) {
                await tx.$executeRawUnsafe(`DELETE FROM "${model}" WHERE "tenantId" = $1`, tenantId);
            }
        });
    }

    beforeAll(async () => {
        // Pin the lookup hashes to their own key, as the runbook's first step
        // does, so swapping the master key does not move them mid-test.
        process.env.LOOKUP_HASH_KEY = KEY_A;
        useKeys(KEY_A);
        const slug = `crm-rewrap-${Date.now()}`;
        const tenant = await createTenantWithDek({ name: slug, slug });
        tenantId = tenant.id;
        const email = `${slug}@example.test`;
        const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'crm rewrap' } });
        userId = user.id;
        for (const [model, fields] of POPULATION) await seed(model, fields);
    });

    afterAll(async () => {
        await cleanup();
        restore('DATA_ENCRYPTION_KEY', saved.primary);
        restore('DATA_ENCRYPTION_KEY_PREVIOUS', saved.previous);
        restore('LOOKUP_HASH_KEY', saved.lookup);
        _resetKeyCache();
        _resetTenantDekCache();
        await prisma.$disconnect();
    });

    it('covers every frozen CRM table, and every one is in the manifest', () => {
        // Zero is never complete: a manifest read that found no CRM model would
        // otherwise pass every assertion below vacuously.
        expect(POPULATION.length).toBeGreaterThanOrEqual(Object.keys(FROZEN).length);
        const manifest = new Map(POPULATION);
        for (const [model, fields] of Object.entries(FROZEN)) {
            expect(manifest.get(model)).toEqual(expect.arrayContaining([...fields]));
        }
        for (const [model] of POPULATION) expect(SEED).toHaveProperty(model);
    });

    it('re-wraps every CRM column, which still reads once the old key is retired', async () => {
        // The operator's rotation: B is primary, A the previous key.
        useKeys(KEY_B, KEY_A);
        const result = await runKeyRotation({ tenantId, initiatedByUserId: userId });

        // Every column is judged before any assertion, so a failure names
        // every table the rotation could not re-wrap, not just the first.
        const notRewrapped: string[] = [];
        for (const [model, fields] of POPULATION) {
            for (const field of fields) {
                const entry = result.perField.find((f) => f.model === model && f.field === field);
                const after = await stored(model, field);
                const ok = entry?.scanned === 1 && entry.rewritten === 1 && entry.errors === 0
                    && after !== sealed.get(`${model}.${field}`)
                    && after?.startsWith('v1:') === true;
                if (!ok) notRewrapped.push(`${model}.${field}`);
            }
        }
        expect(notRewrapped).toEqual([]);
        expect(result.totalErrors).toBe(0);

        // The runbook's last step: retire the previous key. Every value reads.
        useKeys(KEY_B);
        for (const [model, fields] of POPULATION) {
            for (const field of fields) {
                const after = await stored(model, field);
                expect(decryptField(after as string)).toBe(plaintextOf(model, field));
            }
        }
        // The control: the value as it was before the rotation no longer
        // reads, so the swap above is real.
        const [firstModel, firstFields] = POPULATION[0];
        expect(() => decryptField(sealed.get(`${firstModel}.${firstFields[0]}`) as string)).toThrow();
    });

    describe('and a change that is not a re-wrap is still refused', () => {
        const cases = Object.entries(FROZEN).flatMap(([model, fields]) => fields.map((f) => [model, f] as const));

        it.each(cases)('%s.%s refuses plaintext', async (model, field) => {
            await expect(
                prisma.$executeRawUnsafe(
                    `UPDATE "${model}" SET "${field}" = $1 WHERE id = $2`,
                    'crm-rewrap plaintext',
                    rowIds.get(model),
                ),
            ).rejects.toThrow(REFUSED_BY_ITS_TRIGGER);
        });

        it.each(cases)('%s.%s refuses a v2 value put back under the master key', async (model, field) => {
            const id = rowIds.get(model);
            // v1 -> v2 is the tenant-DEK sweep's own re-wrap, and is admitted.
            await expect(
                prisma.$executeRawUnsafe(`UPDATE "${model}" SET "${field}" = $1 WHERE id = $2`, 'v2:crm-rewrap-dek', id),
            ).resolves.toBe(1);
            await expect(
                prisma.$executeRawUnsafe(`UPDATE "${model}" SET "${field}" = $1 WHERE id = $2`, 'v1:crm-rewrap-kek', id),
            ).rejects.toThrow(REFUSED_BY_ITS_TRIGGER);
        });

        it('refuses a re-wrap that also moves another column of a committed import row', async () => {
            const id = rowIds.get('CrmImportRow');
            await expect(
                prisma.$executeRawUnsafe(
                    `UPDATE "CrmImportRow" SET "stagedCells" = $1, "rejectReason" = NULL, "decidedAt" = $2::timestamptz, "decidedByUserId" = $3 WHERE id = $4`,
                    'v2:crm-rewrap-again', NOW, 'crm-rewrap-user', id,
                ),
            ).rejects.toThrow(/CRM_IMPORT_ROW_COMMITTED/);
        });
    });
});
