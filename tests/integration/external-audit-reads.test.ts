/**
 * #6043 (auditor step 14) — the External auditor's reads against a real
 * database, two tenants:
 *
 *   - a `CYCLES` grant lists exactly what its cycle reaches, never tenant B's;
 *   - a detail read outside the scope is a 404;
 *   - TEXT evidence shows its body; a FILE's storage key never leaves;
 *   - the evidence download passes the member gates, refuses an out-of-scope
 *     file and writes `EVIDENCE_DOWNLOADED`;
 *   - an area the grant does not name is refused with an `AUTHZ_DENIED` row;
 *   - the pack view names nobody and refuses a draft pack.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { Readable } from 'stream';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveExternalAuditAuthority } from '@/lib/external-audit/authority';
import {
    downloadExternalAuditEvidenceFile,
    getExternalAuditOverview,
    getExternalAuditControl,
    getExternalAuditEvidence,
    getExternalAuditPackView,
    listExternalAuditControls,
    listExternalAuditEvidence,
    listExternalAuditFindings,
    listExternalAuditRisks,
} from '@/app-layer/usecases/external-audit-reads';
import type { RequestContext } from '@/app-layer/types';
import { getProviderByName } from '@/lib/storage';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();

const TAG = `xar-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
const LATER = new Date(Date.now() + 30 * 24 * 3600 * 1000);
const ids: Record<string, string> = {};
const FILE_BYTES = 'in-scope bytes';
const writtenKeys: string[] = [];
let ctx: RequestContext;

async function seedTenant(t: string, s: string) {
    await prisma.tenant.create({ data: { id: t, name: t, slug: `${TAG}-${s}` } });
    const email = `${TAG}-${s}@example.test`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Granter ${s}` } });
    ids[`user-${s}`] = user.id;
    await prisma.tenantMembership.create({
        data: { tenantId: t, userId: user.id, role: Role.ADMIN, status: MembershipStatus.ACTIVE },
    });
    const cycle = await prisma.auditCycle.create({
        data: { tenantId: t, frameworkKey: `${TAG}-in`, frameworkVersion: '1', name: `Cycle ${s}`, createdByUserId: user.id },
    });
    ids[`cycle-${s}`] = cycle.id;
    const control = async (name: string, req: string) => {
        const c = await prisma.control.create({ data: { tenantId: t, name: `${name}-${s}`, ownerUserId: user.id } });
        await prisma.controlRequirementLink.create({ data: { tenantId: t, controlId: c.id, requirementId: ids[req] } });
        return c.id;
    };
    ids[`cIn-${s}`] = await control('in', 'req-in');
    ids[`cOut-${s}`] = await control('out', 'req-out');

    const evidence = async (title: string, controlId: string, data: Record<string, unknown>) => {
        const e = await prisma.evidence.create({ data: { tenantId: t, title, ...data } as never });
        await prisma.evidenceControlLink.create({ data: { tenantId: t, evidenceId: e.id, controlId } });
        return e.id;
    };
    ids[`eText-${s}`] = await evidence('text-in', ids[`cIn-${s}`], { type: 'TEXT', content: 'the text body' });
    ids[`eOut-${s}`] = await evidence('text-out', ids[`cOut-${s}`], { type: 'TEXT', content: 'other' });
    const file = async (name: string) =>
        prisma.fileRecord.create({
            data: {
                tenantId: t,
                pathKey: `tenants/${t}/${TAG}/${name}`,
                originalName: `${name}.pdf`,
                mimeType: 'application/pdf',
                sizeBytes: 10,
                sha256: `${TAG}${name}`.padEnd(64, '0').slice(0, 64),
                status: 'STORED',
                scanStatus: 'CLEAN',
                uploadedByUserId: user.id,
            },
        });
    const fIn = await file('in');
    const fOut = await file('out');
    // The download streams real bytes, so they must exist at the key.
    await getProviderByName('local').write(fIn.pathKey, Buffer.from(FILE_BYTES));
    writtenKeys.push(fIn.pathKey);
    ids[`fIn-${s}`] = fIn.id;
    ids[`fOut-${s}`] = fOut.id;
    ids[`eFile-${s}`] = await evidence('file-in', ids[`cIn-${s}`], {
        type: 'FILE',
        content: fIn.pathKey,
        fileRecordId: fIn.id,
    });
    await evidence('file-out', ids[`cOut-${s}`], { type: 'FILE', content: fOut.pathKey, fileRecordId: fOut.id });

    await prisma.finding.create({
        data: { tenantId: t, title: `fnd-in-${s}`, description: 'd', severity: 'LOW', type: 'OBSERVATION', controlId: ids[`cIn-${s}`], assigneeUserId: user.id },
    });
    await prisma.finding.create({
        data: { tenantId: t, title: `fnd-out-${s}`, description: 'd', severity: 'LOW', type: 'OBSERVATION', controlId: ids[`cOut-${s}`] },
    });

    const frozen = await prisma.auditPack.create({
        data: { tenantId: t, auditCycleId: cycle.id, name: `pack-${s}`, status: 'FROZEN', frozenAt: new Date() },
    });
    ids[`pack-${s}`] = frozen.id;
    await prisma.auditPackItem.create({
        data: {
            tenantId: t,
            auditPackId: frozen.id,
            entityType: 'CONTROL',
            entityId: ids[`cIn-${s}`],
            snapshotJson: JSON.stringify({ code: 'A.1', name: 'In', owner: user.id, objective: 'obj' }),
        },
    });
    const draft = await prisma.auditPack.create({ data: { tenantId: t, auditCycleId: cycle.id, name: `draft-${s}` } });
    ids[`draft-${s}`] = draft.id;
}

async function clear() {
    const w = { where: { tenantId: { in: [A, B] } } };
    await prisma.externalAuditorGrant.deleteMany(w);
    await prisma.auditPackItem.deleteMany(w);
    await prisma.auditPack.deleteMany(w);
    await prisma.finding.deleteMany(w);
    await prisma.evidenceControlLink.deleteMany(w);
    await prisma.evidence.deleteMany(w);
    await prisma.fileRecord.deleteMany(w);
    await prisma.controlRequirementLink.deleteMany(w);
    await prisma.control.deleteMany(w);
    await prisma.auditCycle.deleteMany(w);
    await prisma.tenantMembership.deleteMany(w);
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.user.deleteMany({ where: { email: { startsWith: TAG } } });
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.frameworkRequirement.deleteMany({ where: { framework: { key: { startsWith: TAG } } } });
    await prisma.framework.deleteMany({ where: { key: { startsWith: TAG } } });
}

describeFn('External auditor reads (real DB)', () => {
    beforeAll(async () => {
        const fwIn = await prisma.framework.create({ data: { key: `${TAG}-in`, name: 'In' } });
        const fwOut = await prisma.framework.create({ data: { key: `${TAG}-out`, name: 'Out' } });
        ids['req-in'] = (await prisma.frameworkRequirement.create({ data: { frameworkId: fwIn.id, code: 'I.1', title: 'In' } })).id;
        ids['req-out'] = (await prisma.frameworkRequirement.create({ data: { frameworkId: fwOut.id, code: 'O.1', title: 'Out' } })).id;
        await seedTenant(A, 'a');
        await seedTenant(B, 'b');

        const email = `${TAG}-auditor@example.test`;
        const auditor = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
        const membership = await prisma.tenantMembership.create({
            data: { tenantId: A, userId: auditor.id, role: Role.EXTERNAL_AUDITOR, status: MembershipStatus.ACTIVE },
        });
        await prisma.externalAuditorGrant.create({
            data: {
                tenantId: A,
                membershipId: membership.id,
                scopeMode: 'CYCLES',
                expiresAt: LATER,
                createdByUserId: ids['user-a'],
                areas: {
                    create: [
                        { area: 'CONTROLS' },
                        { area: 'EVIDENCE', canDownload: true },
                        { area: 'FINDINGS' },
                        { area: 'AUDIT_PACKS' },
                    ],
                },
                cycles: { create: [{ auditCycleId: ids['cycle-a'] }] },
            },
        });
        const externalAudit = await resolveExternalAuditAuthority(prisma, {
            tenantId: A,
            membershipId: membership.id,
            now: new Date(),
        });
        ctx = makeRequestContext('EXTERNAL_AUDITOR', { tenantId: A, userId: auditor.id, externalAudit });
    }, 120_000);

    afterAll(async () => {
        const local = getProviderByName('local');
        await Promise.all(writtenKeys.map((k) => local.delete(k).catch(() => undefined)));
        await clear();
        await prisma.$disconnect();
    }, 120_000);

    it('lists exactly what the cycle reaches, and nothing of tenant B', async () => {
        const controls = await listExternalAuditControls(ctx);
        expect(controls.items.map((c) => c.id)).toEqual([ids['cIn-a']]);
        expect(controls.items[0]).not.toHaveProperty('ownerUserId');

        const evidence = await listExternalAuditEvidence(ctx);
        expect(evidence.items.map((e) => e.id).sort()).toEqual([ids['eFile-a'], ids['eText-a']].sort());

        const findings = await listExternalAuditFindings(ctx);
        expect(findings.items.map((f) => f.title)).toEqual(['fnd-in-a']);
        expect(JSON.stringify(findings.items)).not.toContain(ids['user-a']);
    });

    it('a detail read outside the scope is a 404', async () => {
        await expect(getExternalAuditControl(ctx, ids['cOut-a'])).rejects.toMatchObject({ status: 404 });
        await expect(getExternalAuditControl(ctx, ids['cIn-b'])).rejects.toMatchObject({ status: 404 });
        await expect(getExternalAuditEvidence(ctx, ids['eOut-a'])).rejects.toMatchObject({ status: 404 });
    });

    it('the grant overview names the granter by display name, the cycle, and only the granted areas', async () => {
        const out = await getExternalAuditOverview(ctx);
        expect(out).toMatchObject({ granted: true, workspaceName: A, grantedBy: 'Granter a', cycles: ['Cycle a'] });
        if (out.granted) expect(out.areas.map((x) => x.area)).not.toContain('RISKS');
        expect(JSON.stringify(out)).not.toContain('@example.test');
    });

    it('TEXT evidence shows its body; a FILE never shows its storage key', async () => {
        expect((await getExternalAuditEvidence(ctx, ids['eText-a'])).content).toBe('the text body');
        expect((await getExternalAuditEvidence(ctx, ids['eFile-a'])).content).toBeNull();
    });

    it('downloads an in-scope file through the member gates and records it', async () => {
        const result = await downloadExternalAuditEvidenceFile(ctx, ids['fIn-a']);
        expect(result.mode).toBe('stream');
        if (result.mode === 'stream') {
            const chunks: Buffer[] = [];
            for await (const chunk of result.stream as unknown as Readable) chunks.push(Buffer.from(chunk));
            expect(Buffer.concat(chunks).toString()).toBe(FILE_BYTES);
        }
        const row = await prisma.auditLog.findFirst({
            where: { tenantId: A, action: 'EVIDENCE_DOWNLOADED', entityId: ids['fIn-a'] },
            select: { userId: true },
        });
        expect(row?.userId).toBe(ctx.userId);
    });

    it('refuses an out-of-scope file and another tenant’s', async () => {
        await expect(downloadExternalAuditEvidenceFile(ctx, ids['fOut-a'])).rejects.toMatchObject({ status: 404 });
        await expect(downloadExternalAuditEvidenceFile(ctx, ids['fIn-b'])).rejects.toMatchObject({ status: 404 });
    });

    it('refuses an area the grant does not name, with an AUTHZ_DENIED row', async () => {
        await expect(listExternalAuditRisks(ctx)).rejects.toMatchObject({ status: 403 });
        const row = await prisma.auditLog.findFirst({
            where: { tenantId: A, action: 'AUTHZ_DENIED', entity: 'ExternalAuditArea', entityId: 'RISKS' },
            select: { id: true },
        });
        expect(row).not.toBeNull();
    });

    it('the pack view names nobody, and a draft pack is a 404', async () => {
        const view = await getExternalAuditPackView(ctx, ids['pack-a']);
        expect(view.items).toHaveLength(1);
        expect(JSON.parse(view.items[0].snapshotJson!)).toEqual({ code: 'A.1', name: 'In', objective: 'obj' });
        await expect(getExternalAuditPackView(ctx, ids['draft-a'])).rejects.toMatchObject({ status: 404 });
        await expect(getExternalAuditPackView(ctx, ids['pack-b'])).rejects.toMatchObject({ status: 404 });
    });
});
