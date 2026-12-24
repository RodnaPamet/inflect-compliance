/**
 * Infleqt Audit 4Uh (#6451) against a real database: the firm's tags on an
 * evidence request (owner decisions 128-131).
 *
 *   - created by typing: a typed tag is trimmed, its spaces made one, and is
 *     one tag whatever its case; a tag the workspace already uses keeps the
 *     spelling it was first given; putting one on twice is one tag;
 *   - a workspace's own (128): offered and counted from this workspace only;
 *   - firm only (129): no client read carries a tag;
 *   - put on and taken off by fieldwork at any status, a cancelled request
 *     included (130); a reader and a Client are refused, and a completed
 *     audit's requests no longer change;
 *   - at most ten a request, forty characters a tag;
 *   - the list filters by a tag, and copying forward brings the tags (131);
 *   - the database refuses changing a tag;
 *   - another tenant can neither add nor remove one.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    getEvidenceRequest,
    listEvidenceRequests,
    openEvidenceRequests,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { addRequestTag, listWorkspaceRequestTags, removeRequestTag } from '@/app-layer/usecases/evidence-request-tags';
import { getClientEvidenceRequest, listClientEvidenceRequests } from '@/app-layer/usecases/client-evidence-requests';
import { REQUEST_TAG_CAP } from '@/lib/audit-evidence-requests/tags';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const ORG = 'req-tags-firm';
const A = 'req-tags-a';
const B = 'req-tags-b';
const EMAIL = '@req-tags-it.test';
const KEYS = ['lead', 'colleague', 'reader', 'client', 'other'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let nextAuditId = '';
let closedAuditId = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role, clientLevel?: 'MANAGER' | 'CONTRIBUTOR') {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

async function newRequest(title: string, open: boolean, onAudit = auditId, tags?: string[]): Promise<string> {
    const r = await createEvidenceRequest(ctx.lead, { auditId: onAudit, title, requesteeIds: [people.client], tags });
    if (open) await openEvidenceRequests(ctx.lead, { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

const labels = async (requestId: string) => (await getEvidenceRequest(ctx.lead, requestId)).tags?.map((t) => t.label);

beforeAll(async () => {
    await clear();
    // An audit firm's client workspace: copying forward is the audit edition's.
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await member('lead', A, Role.AUDITOR);
    await member('colleague', A, Role.AUDITOR);
    await member('reader', A, Role.READER);
    await member('client', A, Role.CLIENT, 'MANAGER');
    await member('other', B, Role.AUDITOR);
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    nextAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2027 audit', status: 'PLANNED' } })).id;
    closedAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2025 audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('typing a tag', () => {
    it('trims it, makes its spaces one, and keeps one tag whatever its case', async () => {
        const id = await newRequest('Inventory count', true);
        const first = await addRequestTag(ctx.lead, id, '  Year   end ');
        expect(first).toMatchObject({ label: 'Year end', key: 'year end' });
        const again = await addRequestTag(ctx.colleague, id, 'YEAR END');
        expect(again.id).toBe(first.id);
        expect(await labels(id)).toEqual(['Year end']);
    });

    it('a tag the workspace already uses keeps its first spelling on another request', async () => {
        const id = await newRequest('Payroll walkthrough', true);
        const tag = await addRequestTag(ctx.colleague, id, 'year END');
        expect(tag.label).toBe('Year end');
    });

    it('is created on the form too, by fieldwork only', async () => {
        const id = await newRequest('Bank confirmations', false, auditId, ['Cash', 'cash', 'Third party']);
        expect(await labels(id)).toEqual(['Cash', 'Third party']);
        await expect(
            createEvidenceRequest(ctx.reader, { auditId, title: 'Not allowed', tags: ['Cash'] }),
        ).rejects.toMatchObject({ status: 403 });
    });

    it('refuses an empty tag, a long one, and an eleventh', async () => {
        const id = await newRequest('Many tags', true);
        await expect(addRequestTag(ctx.lead, id, '   ')).rejects.toMatchObject({ status: 400 });
        await expect(addRequestTag(ctx.lead, id, 'x'.repeat(41))).rejects.toMatchObject({ status: 400 });
        for (let i = 1; i <= REQUEST_TAG_CAP; i++) await addRequestTag(ctx.lead, id, `tag ${i}`);
        await expect(addRequestTag(ctx.lead, id, 'one too many')).rejects.toMatchObject({ status: 409 });
        // Putting on one it carries is not an eleventh.
        await expect(addRequestTag(ctx.lead, id, 'TAG 1')).resolves.toMatchObject({ label: 'tag 1' });
    });
});

describe('who tags', () => {
    it('fieldwork tags a cancelled request too; the tagger need not be on it', async () => {
        const id = await newRequest('Cancelled one', true);
        await transitionEvidenceRequest(ctx.lead, id, { transition: 'CANCEL' });
        const tag = await addRequestTag(ctx.colleague, id, 'Dropped');
        await removeRequestTag(ctx.colleague, id, tag.id);
        expect(await labels(id)).toEqual([]);
    });

    it('refuses a reader and a Client, and offers neither the change', async () => {
        const id = await newRequest('Readers look', true);
        const tag = await addRequestTag(ctx.lead, id, 'Look only');
        await expect(addRequestTag(ctx.reader, id, 'Mine')).rejects.toMatchObject({ status: 403 });
        await expect(removeRequestTag(ctx.reader, id, tag.id)).rejects.toMatchObject({ status: 403 });
        await expect(addRequestTag(ctx.client, id, 'Mine')).rejects.toMatchObject({ status: 403 });
        const asReader = await getEvidenceRequest(ctx.reader, id);
        expect(asReader.tags?.map((t) => t.label)).toEqual(['Look only']);
        expect(asReader.tagsEditable).toBe(false);
        expect((await getEvidenceRequest(ctx.lead, id)).tagsEditable).toBe(true);
    });

    it("a completed audit's requests keep their tags as they are", async () => {
        const id = await newRequest('Closed year', true, closedAuditId);
        const tag = await addRequestTag(ctx.lead, id, 'Prior year');
        await prisma.audit.update({ where: { id: closedAuditId }, data: { status: 'COMPLETED' } });
        await expect(addRequestTag(ctx.lead, id, 'Late')).rejects.toMatchObject({ status: 409 });
        await expect(removeRequestTag(ctx.lead, id, tag.id)).rejects.toMatchObject({ status: 409 });
        expect((await getEvidenceRequest(ctx.lead, id)).tagsEditable).toBe(false);
    });
});

describe('firm only', () => {
    it('no client read carries a tag', async () => {
        const id = await newRequest('Client asked', true);
        await addRequestTag(ctx.lead, id, 'Sensitive internal');
        const one = await getClientEvidenceRequest(ctx.client, id);
        const list = await listClientEvidenceRequests(ctx.client, {});
        const both = JSON.stringify({ one, list });
        expect(both).not.toContain('Sensitive internal');
        expect(both).not.toContain('"tags"');
        await expect(listWorkspaceRequestTags(ctx.client)).rejects.toMatchObject({ status: 403 });
    });
});

describe('the workspace tags and the list', () => {
    it('offers this workspace’s tags, most used first, and the list filters by one', async () => {
        const one = await newRequest('Stock one', true);
        const two = await newRequest('Stock two', true);
        await addRequestTag(ctx.lead, one, 'Stock');
        await addRequestTag(ctx.lead, two, 'stock');
        await addRequestTag(ctx.lead, two, 'Second look');

        const { tags } = await listWorkspaceRequestTags(ctx.lead);
        const stock = tags.find((t) => t.key === 'stock');
        expect(stock).toMatchObject({ label: 'Stock', count: 2 });
        expect(tags.findIndex((t) => t.key === 'stock')).toBeLessThan(tags.findIndex((t) => t.key === 'second look'));

        const filtered = await listEvidenceRequests(ctx.lead, { tag: 'STOCK' });
        expect(filtered.requests.map((r) => r.id).sort()).toEqual([one, two].sort());

        // Another workspace sees none of them.
        expect((await listWorkspaceRequestTags(ctx.other)).tags).toEqual([]);
    });

    it('a draft’s tags are counted only for someone who sees drafts', async () => {
        const draft = await newRequest('Hidden draft', false);
        await addRequestTag(ctx.lead, draft, 'Draft only');
        expect((await listWorkspaceRequestTags(ctx.lead)).tags.map((t) => t.key)).toContain('draft only');
        expect((await listWorkspaceRequestTags(ctx.reader)).tags.map((t) => t.key)).not.toContain('draft only');
    });

    it('cancelling a draft does not publish its tags; a request that was sent keeps its own', async () => {
        const draft = await newRequest('Dropped draft', false);
        await addRequestTag(ctx.lead, draft, 'Never sent');
        await transitionEvidenceRequest(ctx.lead, draft, { transition: 'CANCEL' });
        const sent = await newRequest('Sent, then dropped', true);
        await addRequestTag(ctx.lead, sent, 'Was sent');
        await transitionEvidenceRequest(ctx.lead, sent, { transition: 'CANCEL' });

        const keys = async (c: RequestContext) => (await listWorkspaceRequestTags(c)).tags.map((t) => t.key);
        expect(await keys(ctx.lead)).toEqual(expect.arrayContaining(['never sent', 'was sent']));
        const reader = await keys(ctx.reader);
        expect(reader).toContain('was sent');
        expect(reader).not.toContain('never sent');
    });
});

describe('copying forward', () => {
    it('brings each request’s tags, always', async () => {
        const source = await newRequest('Year-on-year count', false);
        await addRequestTag(ctx.lead, source, 'Rolled forward');
        await addRequestTag(ctx.lead, source, 'Stock');
        const copy = await copyEvidenceRequestsForward(ctx.lead, {
            fromAuditId: auditId,
            toAuditId: nextAuditId,
            requestIds: [source],
            copyTemplates: false,
        });
        expect(copy.tagsCopied).toBe(2);
        expect((await labels(copy.createdIds[0]))?.sort()).toEqual(['Rolled forward', 'Stock']);
    });
});

describe('the database', () => {
    it('refuses changing a tag, and a label that is not trimmed', async () => {
        const id = await newRequest('Frozen tag', true);
        const tag = await addRequestTag(ctx.lead, id, 'Frozen');
        await expect(
            prisma.auditEvidenceRequestTag.update({ where: { id: tag.id }, data: { tagLabel: 'Thawed', tagKey: 'thawed' } }),
        ).rejects.toThrow(/EVIDENCE_REQUEST_TAG_IMMUTABLE/);
        await expect(
            prisma.auditEvidenceRequestTag.create({
                data: { tenantId: A, requestId: id, tagLabel: ' padded', tagKey: ' padded', addedByUserId: people.lead },
            }),
        ).rejects.toThrow(/label_shape/);
        await expect(
            prisma.auditEvidenceRequestTag.create({
                data: { tenantId: A, requestId: id, tagLabel: 'Upper', tagKey: 'Upper', addedByUserId: people.lead },
            }),
        ).rejects.toThrow(/key_folded/);
    });
});

describe('another tenant', () => {
    it('can neither add nor remove a tag', async () => {
        const id = await newRequest('Tenant A only', true);
        const tag = await addRequestTag(ctx.lead, id, 'Ours');
        await expect(addRequestTag(ctx.other, id, 'Theirs')).rejects.toMatchObject({ status: 404 });
        await expect(removeRequestTag(ctx.other, id, tag.id)).rejects.toMatchObject({ status: 404 });
        expect(await labels(id)).toEqual(['Ours']);
    });
});
