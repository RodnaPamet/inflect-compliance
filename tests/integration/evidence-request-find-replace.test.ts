/**
 * Infleqt Audit 4Up (#6459) against a real database: find and replace across
 * one audit's request titles and descriptions (owner decisions 164-167).
 *
 *   - the preview lists every request the text occurs in, with what it becomes,
 *     and changes nothing; case is ignored unless asked, and the text is found
 *     literally;
 *   - the apply changes the requests named and audits each one, plus the act;
 *   - the edit rule decides each request: another requester's request and a
 *     cancelled one are skipped with the reason (decision 164);
 *   - a request changed since its preview is skipped, never changed blind;
 *   - a title that would be empty or too long is left as it is;
 *   - nobody is told (decision 166);
 *   - a reader is refused, a closed audit is refused, and outside the audit
 *     edition it is refused (decision 167);
 *   - two tenants: another workspace's request can never be named.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    getEvidenceRequest,
    importEvidenceRequests,
    openEvidenceRequests,
    previewEvidenceRequestReplace,
    replaceInEvidenceRequests,
    transitionEvidenceRequest,
    type EvidenceRequestReplaceInput,
} from '@/app-layer/usecases/audit-evidence-requests';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'replace-it-a';
const B = 'replace-it-b';
const C = 'replace-it-c';
const ORG = 'replace-it-org';
const EMAIL = '@replace-it.test';
const PEOPLE = ['auditor', 'auditor2', 'reader', 'client', 'bAuditor', 'cAuditor'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let audit = '';
let closedAudit = '';
let bAudit = '';
let cAudit = '';

async function clear() {
    for (const t of [A, B, C]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B, C] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Person ${key}` } });
    people[key] = u.id;
    await prisma.tenantMembership.create({
        data: { tenantId, userId: u.id, role, ...(role === Role.CLIENT ? { clientLevel: 'MANAGER' as const } : {}) },
    });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(role === Role.CLIENT ? { client: { level: 'MANAGER' as const } } : {}),
    });
}

async function request(auditId: string, title: string, description: string | null, who = 'auditor', open = true) {
    const asked = ctx[who].tenantId === A ? [people.client] : [];
    const r = await createEvidenceRequest(ctx[who], { auditId, title, description, requesteeIds: asked });
    if (open && asked.length > 0) await openEvidenceRequests(ctx[who], { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as { status?: number }).status ?? (err as Error).name;
    }
    return 'RESOLVED';
}

function input(over: Partial<EvidenceRequestReplaceInput> = {}): EvidenceRequestReplaceInput {
    return { auditId: audit, find: 'FY2025', replacement: 'FY2026', matchCase: false, fields: ['title', 'description'], ...over };
}

/** A request's title and description as the firm reads them (the description is encrypted at rest). */
async function textOf(id: string, who = 'auditor') {
    const view = await getEvidenceRequest(ctx[who], id);
    return { title: view.title, description: view.description };
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C } });
    await member('auditor', A, Role.ADMIN);
    await member('auditor2', A, Role.ADMIN);
    await member('reader', A, Role.READER);
    await member('client', A, Role.CLIENT);
    await member('bAuditor', B, Role.ADMIN);
    await member('cAuditor', C, Role.ADMIN);
    audit = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    closedAudit = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2024 audit', status: 'COMPLETED' } })).id;
    bAudit = (await prisma.audit.create({ data: { tenantId: B, title: 'B audit', status: 'IN_PROGRESS' } })).id;
    cAudit = (await prisma.audit.create({ data: { tenantId: C, title: 'C audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('preview and apply', () => {
    it('previews every match without changing anything, then applies to what it showed and audits each', async () => {
        const titled = await request(audit, 'Bank statements FY2025', 'All accounts for fy2025, as at 31 December.');
        const described = await request(audit, 'Payroll', 'The payroll register for FY2025.', 'auditor', false);
        const untouched = await request(audit, 'Fixed assets', 'The register.');

        const preview = await previewEvidenceRequestReplace(ctx.auditor, input());
        const byId = new Map(preview.matches.map((m) => [m.id, m]));
        expect(byId.has(untouched)).toBe(false);
        expect(byId.get(titled)).toMatchObject({
            titleAfter: 'Bank statements FY2026',
            titleMatches: 1,
            descriptionMatches: 1,
            skip: null,
        });
        expect(byId.get(titled)?.descriptionExcerpt?.after).toContain('FY2026');
        expect(byId.get(described)).toMatchObject({ titleAfter: null, titleMatches: 0, descriptionMatches: 1, skip: null });
        expect(preview.changeable).toBe(2);
        expect(preview.occurrences).toBe(3);
        // A preview changes nothing.
        expect((await textOf(titled)).title).toBe('Bank statements FY2025');

        const bellsBefore = await prisma.notification.count({ where: { tenantId: A } });
        const outboxBefore = await prisma.notificationOutbox.count({ where: { tenantId: A } });
        const result = await replaceInEvidenceRequests(ctx.auditor, {
            ...input(),
            requests: preview.matches.filter((m) => m.skip === null).map((m) => ({ id: m.id, fingerprint: m.fingerprint })),
        });
        expect(result.changed).toBe(2);
        expect(result.skipped).toEqual([]);
        expect(await textOf(titled)).toEqual({ title: 'Bank statements FY2026', description: 'All accounts for FY2026, as at 31 December.' });
        expect(await textOf(described)).toEqual({ title: 'Payroll', description: 'The payroll register for FY2026.' });

        const rows = await prisma.auditLog.findMany({
            where: { tenantId: A, entityId: { in: [titled, described, audit] }, action: { in: ['EVIDENCE_REQUEST_UPDATED', 'EVIDENCE_REQUESTS_REPLACED'] } },
            select: { action: true, entityId: true, detailsJson: true },
        });
        expect(rows.filter((r) => r.action === 'EVIDENCE_REQUEST_UPDATED' && (r.detailsJson as { via?: string })?.via === 'find_replace')).toHaveLength(2);
        expect(rows.find((r) => r.action === 'EVIDENCE_REQUESTS_REPLACED')?.detailsJson).toMatchObject({ changed: 2, skipped: 0 });
        // Nobody is told (decision 166).
        expect(await prisma.notification.count({ where: { tenantId: A } })).toBe(bellsBefore);
        expect(await prisma.notificationOutbox.count({ where: { tenantId: A } })).toBe(outboxBefore);
    });

    it('matches case only when asked, finds the text literally, and searches only the fields chosen', async () => {
        const id = await request(audit, 'Cost (a.b) Cost', 'cost of sales (a.b)');
        const ignoring = await previewEvidenceRequestReplace(ctx.auditor, input({ find: 'cost', replacement: 'Spend' }));
        expect(ignoring.matches.find((m) => m.id === id)).toMatchObject({ titleMatches: 2, descriptionMatches: 1 });
        const exact = await previewEvidenceRequestReplace(ctx.auditor, input({ find: 'cost', replacement: 'Spend', matchCase: true }));
        expect(exact.matches.find((m) => m.id === id)).toMatchObject({ titleMatches: 0, descriptionMatches: 1 });
        const literal = await previewEvidenceRequestReplace(ctx.auditor, input({ find: '(a.b)', replacement: '$&' }));
        expect(literal.matches.find((m) => m.id === id)?.titleAfter).toBe('Cost $& Cost');
        const titlesOnly = await previewEvidenceRequestReplace(ctx.auditor, input({ find: 'cost', replacement: 'Spend', fields: ['title'] }));
        expect(titlesOnly.matches.find((m) => m.id === id)).toMatchObject({ descriptionMatches: 0, descriptionExcerpt: null });
    });
});

describe('what is left as it is', () => {
    it("skips another requester's request and a cancelled one, with the reason (decision 164)", async () => {
        const theirs = await request(audit, 'Tax return XQ1', null, 'auditor2');
        const cancelled = await request(audit, 'Leases XQ1', null);
        await transitionEvidenceRequest(ctx.auditor, cancelled, { transition: 'CANCEL' });
        const preview = await previewEvidenceRequestReplace(ctx.auditor, input({ find: 'XQ1', replacement: 'XQ2' }));
        const skip = Object.fromEntries(preview.matches.map((m) => [m.id, m.skip]));
        expect(skip[theirs]).toBe('NOT_A_REQUESTER');
        expect(skip[cancelled]).toBe('WRONG_STATUS');
        expect(preview.changeable).toBe(0);
        // Naming them anyway changes nothing.
        const result = await replaceInEvidenceRequests(ctx.auditor, {
            ...input({ find: 'XQ1', replacement: 'XQ2' }),
            requests: preview.matches.map((m) => ({ id: m.id, fingerprint: m.fingerprint })),
        });
        expect(result.changed).toBe(0);
        expect(Object.fromEntries(result.skipped.map((s) => [s.id, s.reason]))).toEqual({ [theirs]: 'NOT_A_REQUESTER', [cancelled]: 'WRONG_STATUS' });
        expect((await textOf(theirs)).title).toBe('Tax return XQ1');
    });

    it('skips a request changed since its preview, never changing it blind', async () => {
        const id = await request(audit, 'Inventory ZZ7', 'count ZZ7');
        const preview = await previewEvidenceRequestReplace(ctx.auditor, input({ find: 'ZZ7', replacement: 'ZZ8' }));
        const m = preview.matches.find((x) => x.id === id)!;
        // Somebody edits it after the preview.
        await prisma.auditEvidenceRequest.update({ where: { id }, data: { title: 'Inventory ZZ7 (edited)' } });
        const result = await replaceInEvidenceRequests(ctx.auditor, {
            ...input({ find: 'ZZ7', replacement: 'ZZ8' }),
            requests: [{ id, fingerprint: m.fingerprint }],
        });
        expect(result.skipped).toEqual([expect.objectContaining({ id, reason: 'CHANGED' })]);
        expect((await textOf(id)).title).toBe('Inventory ZZ7 (edited)');
    });

    it('leaves a title that would be empty or too long as it is', async () => {
        const empty = await request(audit, 'QQ9', null);
        const long = await request(audit, `${'x'.repeat(190)} WW4`, null);
        const emptyPreview = await previewEvidenceRequestReplace(ctx.auditor, input({ find: 'QQ9', replacement: '' }));
        expect(emptyPreview.matches.find((m) => m.id === empty)?.skip).toBe('TITLE_EMPTY');
        const longPreview = await previewEvidenceRequestReplace(ctx.auditor, input({ find: 'WW4', replacement: 'y'.repeat(20) }));
        expect(longPreview.matches.find((m) => m.id === long)?.skip).toBe('TITLE_TOO_LONG');
    });
});

describe('what is saved is what was previewed (4UH)', () => {
    it('cleans the replacement before planning, and one empty title leaves the others changed', async () => {
        const bare = await request(audit, 'TBD', null);
        const longer = await request(audit, 'Payroll TBD', 'Ask TBD');
        const find = input({ find: 'TBD', replacement: '<Client name>' });
        const preview = await previewEvidenceRequestReplace(ctx.auditor, find);
        const byId = new Map(preview.matches.map((m) => [m.id, m]));
        expect(byId.get(bare)?.skip).toBe('TITLE_EMPTY');
        expect(byId.get(longer)).toMatchObject({ titleAfter: 'Payroll', skip: null });
        expect(byId.get(longer)?.descriptionExcerpt?.after).not.toContain('<');

        const result = await replaceInEvidenceRequests(ctx.auditor, {
            ...find,
            requests: [bare, longer].map((id) => ({ id, fingerprint: byId.get(id)!.fingerprint })),
        });
        expect(result.changedIds).toEqual([longer]);
        expect(result.skipped).toEqual([expect.objectContaining({ id: bare, reason: 'TITLE_EMPTY' })]);
        expect(await textOf(longer)).toEqual({ title: 'Payroll', description: 'Ask' });
    });

    it('a request that already reads as it would is not listed, changed or audited', async () => {
        const tidy = await request(audit, 'ISO 27001 certificate', null);
        const untidy = await request(audit, 'iso 27001 statement', null);
        const find = input({ find: 'iso 27001', replacement: 'ISO 27001' });
        const preview = await previewEvidenceRequestReplace(ctx.auditor, find);
        expect(preview.matches.map((m) => m.id)).toEqual([untidy]);
        expect(preview.occurrences).toBe(1);
        const [{ fingerprint }] = preview.matches;
        await replaceInEvidenceRequests(ctx.auditor, { ...find, requests: [{ id: untidy, fingerprint }] });
        const audited = await prisma.auditLog.count({ where: { tenantId: A, entityId: tidy, action: 'EVIDENCE_REQUEST_UPDATED' } });
        expect(audited).toBe(0);
        expect((await textOf(untidy)).title).toBe('ISO 27001 statement');
    });
});

describe('a large act (4UH)', () => {
    it('changes a few requests at a time, so none stays locked for the whole of it, and is recorded once', async () => {
        const large = (await prisma.audit.create({ data: { tenantId: A, title: 'Large', status: 'IN_PROGRESS' } })).id;
        await importEvidenceRequests(ctx.auditor, {
            auditId: large,
            mode: 'DRAFT',
            notifyByEmail: false,
            rows: Array.from({ length: 120 }, (_, i) => ({ title: `Ledger ${i + 1} KK3` })),
        });
        const find = input({ auditId: large, find: 'KK3', replacement: 'KK4' });
        const preview = await previewEvidenceRequestReplace(ctx.auditor, find);
        const result = await replaceInEvidenceRequests(ctx.auditor, {
            ...find,
            requests: preview.matches.map((m) => ({ id: m.id, fingerprint: m.fingerprint })),
        });
        expect(result).toMatchObject({ changed: 120, skipped: [] });
        expect(await prisma.auditEvidenceRequest.count({ where: { tenantId: A, auditId: large, title: { endsWith: 'KK4' } } })).toBe(120);
        // One transaction for each fifty rows: `xmin` is the transaction that wrote a row.
        const [{ writers }] = await prisma.$queryRaw<[{ writers: number }]>`
            SELECT count(DISTINCT xmin::text)::int AS writers FROM "AuditEvidenceRequest" WHERE "auditId" = ${large}`;
        expect(writers).toBe(3);
        const acts = await prisma.auditLog.findMany({
            where: { tenantId: A, entityId: large, action: 'EVIDENCE_REQUESTS_REPLACED' },
            select: { detailsJson: true },
        });
        expect(acts.map((a) => a.detailsJson)).toEqual([expect.objectContaining({ chosen: 120, changed: 120, skipped: 0 })]);
    });
});

describe('who and where (decision 167)', () => {
    it('refuses a reader, a client, a closed audit and an empty choice', async () => {
        expect(await reasonOf(previewEvidenceRequestReplace(ctx.reader, input()))).toBe('NOT_FIELDWORK');
        expect(await reasonOf(previewEvidenceRequestReplace(ctx.client, input()))).toBe('NO_AUDIT_VIEW');
        expect(await reasonOf(previewEvidenceRequestReplace(ctx.auditor, input({ auditId: closedAudit })))).toBe('AUDIT_READ_ONLY');
        expect(await reasonOf(replaceInEvidenceRequests(ctx.auditor, { ...input(), requests: [] }))).toBe('NOTHING_TO_REPLACE');
    });

    it('is refused outside the audit edition', async () => {
        expect(await reasonOf(previewEvidenceRequestReplace(ctx.cAuditor, input({ auditId: cAudit })))).toBe('NOT_IN_EDITION');
    });

    it("never names another workspace's request", async () => {
        const theirs = await request(bAudit, 'FY2025 trial balance', null, 'bAuditor', false);
        const preview = await previewEvidenceRequestReplace(ctx.bAuditor, input({ auditId: bAudit }));
        const fingerprint = preview.matches.find((m) => m.id === theirs)!.fingerprint;
        // From workspace A, B's request is not one of this audit's.
        expect(await reasonOf(replaceInEvidenceRequests(ctx.auditor, { ...input(), requests: [{ id: theirs, fingerprint }] }))).toBe(404);
        // Nor is B's audit A's to search.
        expect(await reasonOf(previewEvidenceRequestReplace(ctx.auditor, input({ auditId: bAudit })))).toBe(404);
        expect((await textOf(theirs, 'bAuditor')).title).toBe('FY2025 trial balance');
    });
});
