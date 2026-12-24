/**
 * P03.3 — CRM CSV IMPORT (Inflect Business), against the real database with
 * row-level security live.
 *
 * The release gate this part carries: A TEN-ROW IMPORT WITH TWO MATCHES AND
 * ONE REJECT CREATES SEVEN RECORDS, however often it is committed and from
 * however many requests at once. Around it, what the hardening review
 * challenges (P03.H): the same person twice under two spellings with one
 * verified opt-out and an older positive record, merged, split and replayed;
 * a consent column; a formula in a cell; another member's private record; a
 * reversal that keeps what was changed since and every withdrawal; two
 * workspaces carrying one company number; and a workspace without CRM.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmIntakeForm, publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import { readCrmConsentEligibility } from '@/app-layer/usecases/crm/consent';
import { createCrmAccount, updateCrmAccount, verifyCrmIdentifier } from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson, updateCrmPerson } from '@/app-layer/usecases/crm/people';
import { addCrmNote } from '@/app-layer/usecases/crm/timeline';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import {
    decideCrmImportRow,
    exportCrmImportRejects,
    getCrmImport,
    listCrmImportRows,
    mapCrmImport,
    pauseCrmImport,
    resumeCrmImport,
    stageCrmImport,
} from '@/app-layer/usecases/crm/imports';
import { commitCrmImport, listCrmImportKeptRecords, reverseCrmImport } from '@/app-layer/usecases/crm/import-commit';
import type { CrmImportMapping } from '@/lib/crm/import-fields';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cim-a-${SUITE}`;
const ORG_B = `cim-b-${SUITE}`;
const ORG_C = `cim-c-${SUITE}`;
/** Holds CRM: where the imports run. */
const T1 = `cim-t1-${SUITE}`;
/** Another organization's workspace holding CRM, carrying the same company numbers. */
const T2 = `cim-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T3 = `cim-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'seller' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    seller: '',
    reader: '',
    owner2: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

const utf8 = (lines: string[]) => new TextEncoder().encode(lines.join('\n') + '\n');

/** windows-1251 bytes of ASCII and the Bulgarian alphabet (А..я map to 0xC0..0xFF). */
function cp1251(lines: string[]): Uint8Array {
    const text = lines.join('\n') + '\n';
    return Uint8Array.from(Array.from(text), (ch) => {
        const c = ch.codePointAt(0)!;
        if (c < 0x80) return c;
        if (c >= 0x410 && c <= 0x44f) return c - 0x410 + 0xc0;
        throw new Error(`no cp1251 byte for ${ch}`);
    });
}

/** Stage and map a file in one go, as the screens do after a person confirms the mapping. */
async function stagedAndMapped(
    ctx: RequestContext,
    input: { key: string; kind: 'ACCOUNTS' | 'PEOPLE'; source: string; bytes: Uint8Array; mapping: CrmImportMapping; jurisdiction?: string; encoding?: 'windows-1251' },
) {
    const staged = await stageCrmImport(ctx, {
        importKey: input.key,
        kind: input.kind,
        sourceCode: input.source,
        bytes: input.bytes,
        encoding: input.encoding,
    });
    const mapped = await mapCrmImport(ctx, staged.batch.id, {
        expectedVersion: staged.batch.version,
        mapping: input.mapping,
        defaultJurisdiction: input.jurisdiction,
    });
    return mapped.batch;
}

/** Commit until nothing is left; `created` and `matched` are summed over the calls. */
async function committed(ctx: RequestContext, batchId: string) {
    let last = await commitCrmImport(ctx, batchId);
    let created = last.created;
    let matched = last.matched;
    for (let i = 0; i < 10 && last.remaining > 0; i++) {
        last = await commitCrmImport(ctx, batchId);
        created += last.created;
        matched += last.matched;
    }
    return { ...last, created, matched };
}

async function rowsOf(ctx: RequestContext, batchId: string) {
    return (await listCrmImportRows(ctx, batchId, { limit: 100 })).items;
}

const NEWSLETTER = 'Send me the monthly newsletter by e-mail.';

async function publishedForm(tenantId: string, ownerId: string) {
    const owner = await ctxOf(tenantId, ownerId);
    const form = await createCrmIntakeForm(owner, { title: `Newsletter ${randomUUID().slice(0, 6)}` });
    const published = await publishCrmIntakeForm(owner, form.id, {
        expectedVersion: form.version,
        definition: {
            fields: [
                { field: 'personName', required: true },
                { field: 'email', required: true },
            ],
            consents: [{ key: 'newsletter', channel: 'EMAIL', label: NEWSLETTER }],
            sourceCode: 'website-newsletter',
            assigneeUserIds: [user.seller],
        } as never,
    });
    return published.form;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    for (const slug of ORGS) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cim-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CIM ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmImportJournalEntry.deleteMany(inTenants);
    await prisma.crmImportAlias.deleteMany(inTenants);
    await prisma.crmImportRow.deleteMany(inTenants);
    await prisma.crmImportBatch.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmIntakeSubmission.deleteMany(inTenants);
    await prisma.crmIntakeFormVersion.deleteMany(inTenants);
    await prisma.crmIntakeForm.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('a ten-row import with two matches and one reject', () => {
    it('creates seven records, once, however it is committed', async () => {
        const owner = await ctxOf(T1, user.owner);
        // Two customers on file, each carrying a VERIFIED company number.
        const known: string[] = [];
        for (const [name, number] of [
            ['Albatross Holdings', '201234567'],
            ['Brightwater Supply', '202345678'],
        ] as const) {
            const account = await createCrmAccount(owner, { name, identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: number }] });
            const claim = await prisma.crmIdentifier.findFirstOrThrow({ where: { tenantId: T1, accountId: account.id } });
            await verifyCrmIdentifier(owner, claim.id);
            known.push(account.id);
        }
        // Another workspace carries the same numbers, verified too.
        const owner2 = await ctxOf(T2, user.owner2);
        const elsewhere = await createCrmAccount(owner2, {
            name: 'Albatross Holdings',
            identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '201234567' }],
        });
        await verifyCrmIdentifier(owner2, (await prisma.crmIdentifier.findFirstOrThrow({ where: { tenantId: T2, accountId: elsewhere.id } })).id);
        const before = await prisma.crmAccount.count({ where: { tenantId: T1 } });

        const file = utf8([
            'name,company_number',
            'Albatross Holdings EOOD,BG201234567',
            'Brightwater Supply Ltd,202345678',
            ',203456789',
            'Kestrel Joinery,',
            'Морски Бриз ООД,204567890',
            'Orchid Analytics,',
            'Quarry Lane Bakery,',
            'Umbra Optics,',
            'Vintner and Sons,',
            'Zephyr Freight,205678901',
        ]);
        const key = `gate-${SUITE}`;
        const staged = await stageCrmImport(owner, { importKey: key, kind: 'ACCOUNTS', sourceCode: 'legacy-crm', bytes: file });
        expect(staged).toMatchObject({ replayed: false, encodingCertain: true });
        expect(staged.batch).toMatchObject({ status: 'STAGED', rowCount: 10, headers: ['name', 'company_number'] });
        expect(staged.batch.suggestedMapping).toEqual({ name: 0, companyNumber: 1 });

        // The same file under the same key is the import it made; another file under it is refused.
        const replay = await stageCrmImport(owner, { importKey: key, kind: 'ACCOUNTS', sourceCode: 'legacy-crm', bytes: file });
        expect(replay).toMatchObject({ replayed: true, batch: { id: staged.batch.id } });
        await expect(
            stageCrmImport(owner, { importKey: key, kind: 'ACCOUNTS', sourceCode: 'legacy-crm', bytes: utf8(['name', 'Someone Else']) }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_IMPORT_KEY_REUSED' } });

        // The dry run: two matches by verified number, one reject, seven new.
        const mapped = await mapCrmImport(owner, staged.batch.id, {
            expectedVersion: staged.batch.version,
            mapping: staged.batch.suggestedMapping,
            defaultJurisdiction: 'BG',
        });
        expect(mapped.batch.counts).toMatchObject({ toCreate: 7, toMatch: 2, byStatus: { REJECTED: 1, READY: 9, NEEDS_REVIEW: 0 } });
        await expect(
            mapCrmImport(owner, staged.batch.id, { expectedVersion: staged.batch.version, mapping: { name: 0 } }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        const planned = await rowsOf(owner, staged.batch.id);
        expect(planned.find((r) => r.lineNumber === 2)).toMatchObject({ plan: 'MATCH', matchBasis: 'VERIFIED_IDENTIFIER', target: { id: known[0] } });
        expect(planned.find((r) => r.lineNumber === 3)).toMatchObject({ plan: 'MATCH', target: { id: known[1] } });
        expect(planned.find((r) => r.lineNumber === 4)).toMatchObject({ status: 'REJECTED', rejectReason: 'NAME_MISSING' });
        expect(await prisma.crmAccount.count({ where: { tenantId: T1 } })).toBe(before);

        // Two requests commit at once, then a third: seven records, once.
        const results = await Promise.all([commitCrmImport(owner, staged.batch.id), commitCrmImport(owner, staged.batch.id)]);
        expect(results.reduce((n, r) => n + r.created, 0)).toBe(7);
        expect(results.reduce((n, r) => n + r.matched, 0)).toBe(2);
        const again = await commitCrmImport(owner, staged.batch.id);
        expect(again).toMatchObject({ created: 0, matched: 0, remaining: 0, batch: { status: 'COMMITTED' } });

        expect(await prisma.crmAccount.count({ where: { tenantId: T1 } })).toBe(before + 7);
        expect(await prisma.crmAccount.count({ where: { tenantId: T1, source: 'IMPORT' } })).toBe(7);
        expect(
            await prisma.crmImportJournalEntry.count({ where: { tenantId: T1, batchId: staged.batch.id, effect: 'ACCOUNT_CREATED' } }),
        ).toBe(7);
        const cyrillic = await prisma.crmAccount.findFirstOrThrow({ where: { tenantId: T1, nameKey: 'морски бриз оод' } });
        expect(cyrillic).toMatchObject({ name: 'Морски Бриз ООД', visibility: 'TEAM', ownerUserId: user.owner, source: 'IMPORT' });
        // A new record's number is a claim, never verified by an import.
        expect(await prisma.crmIdentifier.findFirstOrThrow({ where: { tenantId: T1, accountId: cyrillic.id } })).toMatchObject({
            value: '204567890',
            verified: false,
        });
        // The matched customers keep their names; the other workspace's twin is untouched.
        expect((await prisma.crmAccount.findUniqueOrThrow({ where: { id: known[0] } })).name).toBe('Albatross Holdings');
        expect(await prisma.crmImportAlias.count({ where: { tenantId: T2 } })).toBe(0);
        expect(await prisma.crmAccount.count({ where: { tenantId: T2 } })).toBe(1);
    });
});

describe('the same person twice, a verified opt-out and an older positive record (P03.H)', () => {
    it('records one identity decision, and neither result is sendable through merge, split and replay, or by a later form', async () => {
        const owner = await ctxOf(T1, user.owner);
        const email = `ivan-${SUITE}@example.test`;
        const point = { channel: 'EMAIL' as const, value: email };

        // The older positive record: the prospect's own form, granting the newsletter.
        const form = await publishedForm(T1, user.owner);
        await submitCrmIntake(form.publicId, {
            submissionKey: `ivan-grant-${SUITE}`,
            formVersion: 1,
            fields: { personName: 'Ivan Petrov', email },
            consents: { newsletter: true },
        });
        expect(await readCrmConsentEligibility(owner, { ...point, purposeKey: 'newsletter' })).toMatchObject({ eligible: true, reason: 'GRANTED' });

        // A legacy export, in windows-1251: the same person under two spellings,
        // opted out under one of them.
        const header = 'име,имейл,отписан';
        const cyrillicRow = `Иван Петров,${email},да`;
        const latinRow = `Ivan Petrov,${email.toUpperCase()},не`;
        const mapping = { fullName: 0, email: 1, optOut: 2 };
        const batch = await stagedAndMapped(owner, {
            key: `ivan-full-${SUITE}`,
            kind: 'PEOPLE',
            source: 'legacy-export',
            bytes: cp1251([header, cyrillicRow, latinRow]),
            mapping,
            encoding: 'windows-1251',
        });
        expect(batch.headers).toEqual(['име', 'имейл', 'отписан']);
        expect(batch.counts).toMatchObject({ toCreate: 1, byStatus: { READY: 1, NEEDS_REVIEW: 1 } });
        const review = (await rowsOf(owner, batch.id)).find((r) => r.status === 'NEEDS_REVIEW')!;
        expect(review).toMatchObject({ lineNumber: 3, matchBasis: 'SAME_IN_FILE', sameAsLine: 2, cells: ['Ivan Petrov', email.toUpperCase(), 'не'] });

        // Committing waits for the decision.
        const waiting = await commitCrmImport(owner, batch.id);
        expect(waiting).toMatchObject({ created: 1, needsReview: 1, batch: { status: 'COMMITTING' } });

        // MERGE: one identity decision, recorded.
        const decided = await decideCrmImportRow(owner, batch.id, review.id, { decision: 'SAME_AS_LINE', lineNumber: 2 });
        expect(decided).toMatchObject({ status: 'READY', matchBasis: 'SAME_AS_LINE', sameAsLine: 2, decided: true });
        const done = await committed(owner, batch.id);
        expect(done).toMatchObject({ matched: 1, batch: { status: 'COMMITTED' } });

        const people = await prisma.crmPerson.findMany({ where: { tenantId: T1, emailHash: crmEmailHash(email) } });
        expect(people).toHaveLength(1);
        expect(people[0]).toMatchObject({ fullName: 'Иван Петров', source: 'IMPORT' });
        const withdrawals = { where: { tenantId: T1, contactHash: crmEmailHash(email)!, kind: 'WITHDRAWN' as const } };
        expect(await prisma.crmConsentEvent.count(withdrawals)).toBe(1);
        expect(await prisma.crmConsentEvent.findFirstOrThrow(withdrawals)).toMatchObject({
            purposeKey: '*',
            source: 'IMPORT',
            withdrawalCode: 'IMPORTED_OPT_OUT',
        });
        expect(await readCrmConsentEligibility(owner, { ...point, purposeKey: 'newsletter' })).toMatchObject({
            eligible: false,
            reason: 'WITHDRAWN_FROM_EVERY_PURPOSE',
        });
        const journal = await prisma.crmImportJournalEntry.findMany({ where: { tenantId: T1, batchId: batch.id }, orderBy: { createdAt: 'asc' } });
        expect(journal.map((e) => e.effect).sort()).toEqual(['ALIAS_ADDED', 'ALIAS_ADDED', 'CONSENT_WITHDRAWN', 'PERSON_CREATED']);

        // SPLIT: each half of the file, under a key of its own, in UTF-8 now.
        for (const [i, row] of [cyrillicRow, latinRow].entries()) {
            const half = await stagedAndMapped(owner, {
                key: `ivan-half-${i}-${SUITE}`,
                kind: 'PEOPLE',
                source: 'legacy-export',
                bytes: utf8([header, row]),
                mapping,
            });
            const [only] = await rowsOf(owner, half.id);
            expect(only).toMatchObject({ status: 'READY', plan: 'MATCH', matchBasis: 'ALIAS', target: { id: people[0].id } });
            expect(await committed(owner, half.id)).toMatchObject({ created: 0, matched: 1, batch: { status: 'COMMITTED' } });
        }

        // REPLAY: the whole file again, under its own key and under a new one.
        const sameKey = await stageCrmImport(owner, {
            importKey: `ivan-full-${SUITE}`,
            kind: 'PEOPLE',
            sourceCode: 'legacy-export',
            bytes: cp1251([header, cyrillicRow, latinRow]),
            encoding: 'windows-1251',
        });
        expect(sameKey).toMatchObject({ replayed: true, batch: { id: batch.id, status: 'COMMITTED' } });
        const replayed = await stagedAndMapped(owner, {
            key: `ivan-replay-${SUITE}`,
            kind: 'PEOPLE',
            source: 'legacy-export',
            bytes: cp1251([header, cyrillicRow, latinRow]),
            mapping,
            encoding: 'windows-1251',
        });
        expect(replayed.counts).toMatchObject({ toMatch: 2, byStatus: { NEEDS_REVIEW: 0 } });
        expect(await committed(owner, replayed.id)).toMatchObject({ created: 0, matched: 2 });

        // One identity decision in all of it, one person, one withdrawal, and the journal as it was.
        expect(await prisma.crmImportRow.count({ where: { tenantId: T1, decidedByUserId: { not: null } } })).toBe(1);
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_IMPORT_ROW_DECIDED' } })).toBe(1);
        expect(await prisma.crmPerson.count({ where: { tenantId: T1, emailHash: crmEmailHash(email) } })).toBe(1);
        expect(await prisma.crmConsentEvent.count(withdrawals)).toBe(1);
        expect(await prisma.crmImportJournalEntry.count({ where: { tenantId: T1, batchId: batch.id } })).toBe(journal.length);
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: T1, source: 'IMPORT', kind: 'GRANTED' } })).toBe(0);
        for (const purposeKey of ['newsletter', 'sales_calls']) {
            expect((await readCrmConsentEligibility(owner, { ...point, purposeKey })).eligible).toBe(false);
        }

        // A form sent in afterwards is recorded, and does not undo the opt-out by itself.
        await submitCrmIntake(form.publicId, {
            submissionKey: `ivan-regrant-${SUITE}`,
            formVersion: 1,
            fields: { personName: 'Ivan Petrov', email },
            consents: { newsletter: true },
        });
        expect(await prisma.crmConsentEvent.count({ where: { ...withdrawals.where, kind: 'GRANTED' } })).toBe(2);
        expect(await readCrmConsentEligibility(owner, { ...point, purposeKey: 'newsletter' })).toMatchObject({
            eligible: false,
            reason: 'WITHDRAWN_FROM_EVERY_PURPOSE',
        });
    });

    it('refuses a consent column, so an import can only ever withdraw', async () => {
        const owner = await ctxOf(T1, user.owner);
        const staged = await stageCrmImport(owner, {
            importKey: `consent-col-${SUITE}`,
            kind: 'PEOPLE',
            sourceCode: 'legacy-export',
            bytes: utf8(['name,email,marketing_consent', `Ana Consent,ana-consent-${SUITE}@example.test,yes`]),
        });
        expect(staged.batch.suggestedMapping).toEqual({ fullName: 0, email: 1 });
        await expect(
            mapCrmImport(owner, staged.batch.id, { expectedVersion: staged.batch.version, mapping: { fullName: 0, email: 1, optOut: 2 } }),
        ).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_IMPORT_CONSENT_COLUMN' } });
    });
});

describe('rejects', () => {
    it('export with every formula escaped, and say why in a code', async () => {
        const owner = await ctxOf(T1, user.owner);
        const batch = await stagedAndMapped(owner, {
            key: `formula-${SUITE}`,
            kind: 'PEOPLE',
            source: 'legacy-export',
            bytes: utf8(['name,email', '"=HYPERLINK(""http://evil.example"",""x"")",not-an-address', `+Plus Name,plus-${SUITE}@example.test`]),
            mapping: { fullName: 0, email: 1 },
        });
        expect(batch.counts.byStatus.REJECTED).toBe(1);
        const out = await exportCrmImportRejects(owner, batch.id, { locale: 'en' });
        expect(out.rows).toBe(1);
        expect(out.csv).toContain('EMAIL_INVALID');
        expect(out.csv).toContain(`'=HYPERLINK`);
        expect(out.csv).not.toMatch(/(^|[,\n])"?=HYPERLINK/);
    });
});

describe('another member’s private record', () => {
    it('is never matched, suggested or named by an import', async () => {
        const seller = await ctxOf(T1, user.seller);
        const owner = await ctxOf(T1, user.owner);
        const email = `vesela-${SUITE}@example.test`;
        const hidden = await createCrmPerson(seller, { fullName: 'Vesela Hidden', email, visibility: 'PRIVATE' });

        const batch = await stagedAndMapped(owner, {
            key: `private-${SUITE}`,
            kind: 'PEOPLE',
            source: 'private-check',
            bytes: utf8(['name,email', `Vesela Hidden,${email}`, 'Vesela Hiden,']),
            mapping: { fullName: 0, email: 1 },
        });
        const rows = await rowsOf(owner, batch.id);
        expect(rows.map((r) => [r.plan, r.matchBasis])).toEqual([
            ['CREATE', 'NEW'],
            ['CREATE', 'NEW'],
        ]);
        expect(rows.flatMap((r) => r.suggestions.map((s) => s.id))).not.toContain(hidden.id);
        const stored = await prisma.crmImportRow.findMany({ where: { tenantId: T1, batchId: batch.id } });
        expect(stored.flatMap((r) => [...r.suggestedIds, r.targetPersonId])).not.toContain(hidden.id);
    });
});

describe('reversing an import', () => {
    it('removes what is unchanged, keeps what was changed since and every withdrawal, and lists what it kept', async () => {
        const owner = await ctxOf(T1, user.owner);
        const accounts = await stagedAndMapped(owner, {
            key: `rev-accounts-${SUITE}`,
            kind: 'ACCOUNTS',
            source: 'rev-src',
            bytes: utf8(['external_id,name', 'R1,Rowan Pottery', 'R2,Sable Ceramics', 'R3,Tamarisk Glass', 'R4,Willow Kilnworks']),
            mapping: { externalId: 0, name: 1 },
        });
        expect(await committed(owner, accounts.id)).toMatchObject({ created: 4 });
        const idOf = async (name: string) => (await prisma.crmAccount.findFirstOrThrow({ where: { tenantId: T1, name } })).id;
        const [r1, r2, r3, r4] = await Promise.all(['Rowan Pottery', 'Sable Ceramics', 'Tamarisk Glass', 'Willow Kilnworks'].map(idOf));

        const petra = `petra-${SUITE}@example.test`;
        const georgi = `georgi-${SUITE}@example.test`;
        const people = await stagedAndMapped(owner, {
            key: `rev-people-${SUITE}`,
            kind: 'PEOPLE',
            source: 'rev-src',
            bytes: utf8(['name,email,opt_out,account_id', `Petra Ilieva,${petra},yes,R1`, `Georgi Nikolov,${georgi},no,R2`]),
            mapping: { fullName: 0, email: 1, optOut: 2, accountExternalId: 3 },
        });
        expect(await committed(owner, people.id)).toMatchObject({ created: 2 });
        const petraId = (await prisma.crmPerson.findFirstOrThrow({ where: { tenantId: T1, emailHash: crmEmailHash(petra) } })).id;
        const georgiRow = await prisma.crmPerson.findFirstOrThrow({ where: { tenantId: T1, emailHash: crmEmailHash(georgi) } });
        expect(await prisma.crmAccountPerson.count({ where: { tenantId: T1, accountId: { in: [r1, r2] } } })).toBe(2);

        // Since the import: Georgi and Sable Ceramics edited, a note on Tamarisk Glass.
        await updateCrmPerson(owner, georgiRow.id, { version: georgiRow.version, phone: '+359 88 123 4567' });
        const sable = await prisma.crmAccount.findUniqueOrThrow({ where: { id: r2 } });
        await updateCrmAccount(owner, r2, { version: sable.version, status: 'CUSTOMER' });
        await addCrmNote(owner, { accountId: r3 }, 'Met at the fair; keep.');

        // Reversing needs the version the caller read; carrying on does not.
        await expect(reverseCrmImport(owner, people.id, { expectedVersion: people.version })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_STALE_VERSION' },
        });
        const peopleNow = await getCrmImport(owner, people.id);
        const reversedPeople = await reverseCrmImport(owner, people.id, { expectedVersion: peopleNow.version });
        expect(reversedPeople.batch).toMatchObject({ status: 'REVERSED', reversing: false });
        // Petra: link, alias and person removed. Georgi: person, link and alias kept. The withdrawal kept.
        expect(reversedPeople.counts).toEqual({ reversed: 3, keptChanged: 3, keptSuppression: 1, alreadyGone: 0, pending: 0 });
        expect(await prisma.crmPerson.count({ where: { id: petraId } })).toBe(0);
        expect(await prisma.crmPerson.count({ where: { id: georgiRow.id } })).toBe(1);
        expect(await prisma.crmAccountPerson.count({ where: { tenantId: T1, personId: georgiRow.id, accountId: r2 } })).toBe(1);
        expect(await readCrmConsentEligibility(owner, { channel: 'EMAIL', value: petra, purposeKey: 'newsletter' })).toMatchObject({
            eligible: false,
            reason: 'WITHDRAWN_FROM_EVERY_PURPOSE',
        });
        expect((await listCrmImportKeptRecords(owner, people.id)).map((k) => k.record?.id)).toEqual([georgiRow.id]);
        // A reversed import is final.
        await expect(resumeCrmImport(owner, people.id, { expectedVersion: reversedPeople.batch.version })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_IMPORT_STATE' },
        });

        // The accounts: Rowan Pottery is as imported again (Petra's link went with her), Willow Kilnworks untouched.
        const accountsNow = await getCrmImport(owner, accounts.id);
        const reversedAccounts = await reverseCrmImport(owner, accounts.id, { expectedVersion: accountsNow.version });
        expect(reversedAccounts.counts).toEqual({ reversed: 4, keptChanged: 4, keptSuppression: 0, alreadyGone: 0, pending: 0 });
        expect(await prisma.crmAccount.count({ where: { id: { in: [r1, r4] } } })).toBe(0);
        expect(await prisma.crmAccount.count({ where: { id: { in: [r2, r3] } } })).toBe(2);
        expect(await prisma.crmImportAlias.count({ where: { tenantId: T1, accountId: { in: [r2, r3] } } })).toBe(2);
        const kept = (await listCrmImportKeptRecords(owner, accounts.id)).map((k) => k.record?.id).sort();
        expect(kept).toEqual([r2, r3].sort());
    });

    it('can be paused and resumed while it waits for decisions', async () => {
        const owner = await ctxOf(T1, user.owner);
        const batch = await stagedAndMapped(owner, {
            key: `pause-${SUITE}`,
            kind: 'ACCOUNTS',
            source: 'pause-src',
            bytes: utf8(['name', 'Paused Company One', 'Paused Company Two']),
            mapping: { name: 0 },
        });
        const paused = await pauseCrmImport(owner, batch.id, { expectedVersion: batch.version });
        expect(paused.status).toBe('PAUSED');
        await expect(commitCrmImport(owner, batch.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_IMPORT_STATE' } });
        const resumed = await resumeCrmImport(owner, batch.id, { expectedVersion: paused.version });
        expect(resumed.status).toBe('READY');
        expect(await committed(owner, batch.id)).toMatchObject({ created: 2, batch: { status: 'COMMITTED' } });
    });
});

describe('who may import', () => {
    it('refuses a member without crm.import, a workspace without CRM, and another workspace’s import', async () => {
        const owner = await ctxOf(T1, user.owner);
        const batch = await stagedAndMapped(owner, {
            key: `who-${SUITE}`,
            kind: 'ACCOUNTS',
            source: 'who-src',
            bytes: utf8(['name', 'Whoever Trading']),
            mapping: { name: 0 },
        });
        const input = { importKey: `who-2-${SUITE}`, kind: 'ACCOUNTS' as const, sourceCode: 'who-src', bytes: utf8(['name', 'X Y']) };
        await expect(stageCrmImport(await ctxOf(T1, user.reader), input)).rejects.toMatchObject({ status: 403 });
        await expect(stageCrmImport(await ctxOf(T1, user.seller), input)).rejects.toMatchObject({ status: 403 });
        await expect(stageCrmImport(await ctxOf(T3, user.owner3), input)).rejects.toMatchObject({
            details: { reason: 'MODULE_NOT_GRANTED' },
        });
        const other = await ctxOf(T2, user.owner2);
        await expect(getCrmImport(other, batch.id)).rejects.toMatchObject({ status: 404 });
        await expect(commitCrmImport(other, batch.id)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmImportBatch.count({ where: { tenantId: { in: [T2, T3] } } })).toBe(0);
    });
});
