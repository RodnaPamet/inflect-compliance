/**
 * The framework evidence-gap panel (F2, owner decisions 2026-12-18) against a
 * real database, through the REAL route and the real security-settings writer.
 *
 *   - The switch: off by default (no row, and a row that never set it), and
 *     with it off the answer is `{ enabled: false }` with nothing computed.
 *     Turning it on writes `EVIDENCE_GAP_PANEL_SWITCH_CHANGED` with both
 *     values; saving the stored value again writes none.
 *   - Admins only: an EDITOR, READER or AUDITOR is refused at the route with
 *     one `AUTHZ_DENIED` row; an OWNER and an ADMIN are answered.
 *   - The answer for one framework: a DIRECT gap and an INHERITED one (with its
 *     mapping and strength as witness), each control with the evidence that
 *     lapses; a control that keeps its evidence is absent; another tenant's
 *     losing control on the same requirement never appears.
 *   - Zero is never complete: a tenant with no current evidence, and a tenant
 *     whose only current evidence is on another framework, are NOT_ASSESSED; a
 *     tenant whose evidence never lapses is NO_GAPS.
 *   - A cut read is INCOMPLETE, names the read and its limit, and claims nothing.
 *   - No coverage figure moves.
 *
 * Every date is relative to the real clock, so the route (which reads
 * `new Date()` itself) and the usecase (pinned to NOW) agree: an item lapsing
 * ten days out lapses inside the 30-day horizon either way.
 */
const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

import { PrismaClient, type Role } from '@prisma/client';
import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { GET } from '@/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/evidence-gaps/route';
import { computeCoverage, getFrameworkEvidenceGaps, type FrameworkEvidenceGaps } from '@/app-layer/usecases/framework';
import { updateTenantSecurityConfig } from '@/app-layer/usecases/tenant-security-settings';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const DAY = 86_400_000;
const NOW = new Date();
const SUITE = randomUUID().slice(0, 8);
const A = `egpanel-a-${SUITE}`; // the rich tenant
const B = `egpanel-b-${SUITE}`; // another tenant, same requirement
const C = `egpanel-c-${SUITE}`; // controls, no evidence
const D = `egpanel-d-${SUITE}`; // evidence that never lapses
const E = `egpanel-e-${SUITE}`; // current evidence only on another framework
const TENANTS = [A, B, C, D, E];
const FW = `EGPANEL-FW-${SUITE}`;
const SRC = `EGPANEL-SRC-${SUITE}`;
const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR'] as const;
type Who = (typeof ROLES)[number];

const users: Record<string, Record<Who, string>> = {};
const req: Record<string, string> = {};
const ctrl: Record<string, string> = {};
const fwIds: string[] = [];

function ctxAs(tenantId: string, who: Who): RequestContext {
    return makeRequestContext(who as Role, { tenantId, tenantSlug: tenantId, userId: users[tenantId][who] });
}

const get = (tenantId: string, key = FW) =>
    GET(new NextRequest(`http://localhost/api/t/${tenantId}/frameworks/${key}/evidence-gaps`), {
        params: Promise.resolve({ tenantSlug: tenantId, frameworkKey: key }),
    });

async function control(tenantId: string, code: string, requirementIds: string[]) {
    const c = await prisma.control.create({
        data: { tenantId, code, name: `Control ${code}`, status: 'IMPLEMENTED', applicability: 'APPLICABLE' },
    });
    for (const requirementId of requirementIds) {
        await prisma.controlRequirementLink.create({ data: { tenantId, controlId: c.id, requirementId } });
    }
    ctrl[`${tenantId}:${code}`] = c.id;
    return c.id;
}

async function evidence(tenantId: string, title: string, controlIds: string[], retentionUntil: Date | null) {
    const e = await prisma.evidence.create({
        data: { tenantId, type: 'TEXT', title, status: 'APPROVED', retentionUntil },
    });
    for (const controlId of controlIds) {
        await prisma.evidenceControlLink.create({ data: { tenantId, evidenceId: e.id, controlId } });
    }
    return e.id;
}

function enabled(r: FrameworkEvidenceGaps) {
    if (!r.enabled) throw new Error('expected the panel to be enabled');
    return r;
}

beforeAll(async () => {
    const mk = async (key: string, codes: string[]) => {
        const fw = await prisma.framework.create({
            data: { key, name: key, version: '1', kind: 'INDUSTRY_STANDARD', sourceUrn: `urn:egpanel:${key}` },
        });
        fwIds.push(fw.id);
        for (const [i, code] of codes.entries()) {
            const r = await prisma.frameworkRequirement.create({
                data: { frameworkId: fw.id, code, title: `${key} ${code} title`, sortOrder: i },
            });
            req[`${key}:${code}`] = r.id;
        }
        return fw;
    };
    const fw = await mk(FW, ['R.1', 'R.2', 'R.3']);
    const src = await mk(SRC, ['S.1', 'S.2']);
    const set = await prisma.requirementMappingSet.create({
        data: { sourceFrameworkId: src.id, targetFrameworkId: fw.id, name: `EGPANEL ${SUITE}` },
    });
    await prisma.requirementMapping.create({
        data: {
            mappingSetId: set.id,
            sourceRequirementId: req[`${SRC}:S.1`],
            targetRequirementId: req[`${FW}:R.2`],
            strength: 'INTERSECT',
        },
    });

    for (const tenantId of TENANTS) {
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
        users[tenantId] = {} as Record<Who, string>;
        for (const who of ROLES) {
            const email = `${who.toLowerCase()}@${tenantId}.test`;
            const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({
                data: { tenantId, userId: user.id, role: who as Role, status: 'ACTIVE' },
            });
            users[tenantId][who] = user.id;
        }
    }
    // The switch is ON for C, D and E from the start; A's is set through the
    // writer in its own test, and B's is never set.
    for (const tenantId of [C, D, E]) {
        await prisma.tenantSecuritySettings.create({ data: { tenantId, evidenceGapPanelEnabled: true } });
    }

    const lapses = new Date(NOW.getTime() + 10 * DAY);
    // ── A ──
    const a1 = await control(A, 'A1', [req[`${FW}:R.1`]]); // DIRECT gap on R.1
    const a2 = await control(A, 'A2', [req[`${SRC}:S.1`]]); // INHERITED gap on R.2 through S.1
    const a3 = await control(A, 'A3', [req[`${FW}:R.2`], req[`${FW}:R.3`]]); // keeps its evidence
    await evidence(A, 'a1 policy scan', [a1], lapses);
    await evidence(A, 'a2 access export', [a2], lapses);
    await evidence(A, 'a3 kept', [a3], null);
    // ── B: another tenant's losing control on the same requirement ──
    const b1 = await control(B, 'B1', [req[`${FW}:R.1`]]);
    await evidence(B, 'b1 lapses', [b1], lapses);
    // ── C: a control, no evidence ──
    await control(C, 'C1', [req[`${FW}:R.1`]]);
    // ── D: evidence that never lapses ──
    const d1 = await control(D, 'D1', [req[`${FW}:R.1`]]);
    await evidence(D, 'd1 kept', [d1], null);
    // ── E: current evidence only on the other framework ──
    const e1 = await control(E, 'E1', [req[`${SRC}:S.2`]]);
    await evidence(E, 'e1 kept', [e1], null);
});

afterAll(async () => {
    for (const table of ['EvidenceControlLink', 'Evidence', 'ControlRequirementLink', 'Control']) {
        await prisma.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    }
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.flatMap((t) => Object.values(users[t] ?? {})) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.requirementMappingSet.deleteMany({ where: { sourceFrameworkId: { in: fwIds } } });
    await prisma.frameworkRequirement.deleteMany({ where: { frameworkId: { in: fwIds } } });
    await prisma.framework.deleteMany({ where: { id: { in: fwIds } } });
    await prisma.$disconnect();
});

describe('the evidence-gap panel switch', () => {
    it('is off by default: with no settings row the answer is { enabled: false }, through the route too', async () => {
        expect(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW })).toEqual({ enabled: false });
        getTenantCtxMock.mockResolvedValue(ctxAs(B, 'ADMIN'));
        const res = await get(B);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ enabled: false });
    });

    it('off computes nothing, even for a framework that does not exist', async () => {
        // A 404 would mean the catalogue was read; off answers before any read.
        expect(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), 'NO-SUCH-FRAMEWORK', { now: NOW })).toEqual({
            enabled: false,
        });
    });

    it('turning it on is audited with both values, and saving it again writes no second event', async () => {
        const events = () =>
            prisma.auditLog.findMany({ where: { tenantId: A, action: 'EVIDENCE_GAP_PANEL_SWITCH_CHANGED' } });
        const on = await updateTenantSecurityConfig(ctxAs(A, 'ADMIN'), { evidenceGapPanelEnabled: true });
        expect(on.evidenceGapPanelEnabled).toBe(true);
        let rows = await events();
        expect(rows).toHaveLength(1);
        expect(rows[0].userId).toBe(users[A].ADMIN);
        expect(rows[0].detailsJson).toMatchObject({
            before: { evidenceGapPanelEnabled: false },
            after: { evidenceGapPanelEnabled: true },
        });
        await updateTenantSecurityConfig(ctxAs(A, 'OWNER'), { evidenceGapPanelEnabled: true });
        rows = await events();
        expect(rows).toHaveLength(1);
    });
});

describe('who may read it', () => {
    it.each(['EDITOR', 'READER', 'AUDITOR'] as const)('%s is refused at the route with one AUTHZ_DENIED row', async (who) => {
        expect(ctxAs(A, who).appPermissions.admin.view).toBe(false);
        getTenantCtxMock.mockResolvedValue(ctxAs(A, who));
        const denials = () => prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED' } });
        const before = await denials();
        const res = await get(A);
        expect(res.status).toBe(403);
        expect(await denials()).toBe(before + 1);
    });

    it('the usecase refuses a non-admin too, whatever calls it', async () => {
        await expect(getFrameworkEvidenceGaps(ctxAs(A, 'EDITOR'), FW, { now: NOW })).rejects.toMatchObject({
            status: 403,
        });
    });

    it.each(['OWNER', 'ADMIN'] as const)('%s is answered through the route', async (who) => {
        getTenantCtxMock.mockResolvedValue(ctxAs(A, who));
        const res = await get(A);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toMatchObject({ enabled: true, status: 'GAPS', horizonDays: 30, truncated: false });
    });
});

describe('the answer for one framework', () => {
    it('names a DIRECT gap and an INHERITED one with their witnesses, and nothing of another tenant', async () => {
        const r = enabled(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW }));
        if (r.status !== 'GAPS') throw new Error(`expected GAPS, got ${r.status}`);
        expect(r.framework).toEqual({ key: FW, name: FW });
        expect(r.horizonDays).toBe(30);
        expect(new Date(r.horizon).getTime() - new Date(r.now).getTime()).toBe(30 * DAY);

        expect(r.requirements.map((x) => [x.code, x.via])).toEqual([
            ['R.1', 'DIRECT'],
            ['R.2', 'INHERITED'],
        ]);
        const [r1, r2] = r.requirements;
        expect(r1.title).toBe(`${FW} R.1 title`);
        expect(r1.controlIds).toEqual([ctrl[`${A}:A1`]]);
        expect(r1.witness).toMatchObject({ controlId: ctrl[`${A}:A1`], linkedRequirementId: req[`${FW}:R.1`] });
        expect(r2.controlIds).toEqual([ctrl[`${A}:A2`]]);
        expect(r2.witness.mapping?.strength).toBe('INTERSECT');
        expect(r2.witness.linkedRequirementId).toBe(req[`${SRC}:S.1`]);

        expect(r.controls.map((c) => c.code).sort()).toEqual(['A1', 'A2']);
        const a1 = r.controls.find((c) => c.code === 'A1')!;
        expect(a1.evidence).toHaveLength(1);
        expect(a1.evidence[0]).toMatchObject({ title: 'a1 policy scan', cause: 'RETENTION_SWEEP' });

        // A3 keeps its evidence; B1 is another tenant's.
        const everyControl = [...r.controls.map((c) => c.controlId), ...r.requirements.flatMap((x) => x.controlIds)];
        expect(everyControl).not.toContain(ctrl[`${A}:A3`]);
        expect(everyControl).not.toContain(ctrl[`${B}:B1`]);
    });

    it('a framework the catalogue does not hold is a 404 while the switch is on', async () => {
        await expect(getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), `NOPE-${SUITE}`, { now: NOW })).rejects.toMatchObject({
            status: 404,
        });
    });

    it('a tenant with no current evidence is NOT_ASSESSED, never "no gaps"', async () => {
        expect(enabled(await getFrameworkEvidenceGaps(ctxAs(C, 'OWNER'), FW, { now: NOW }))).toMatchObject({
            status: 'NOT_ASSESSED',
            reason: 'NO_QUALIFYING_EVIDENCE',
            truncated: false,
        });
    });

    it('a tenant whose current evidence is only on another framework is NOT_ASSESSED for this one', async () => {
        expect(enabled(await getFrameworkEvidenceGaps(ctxAs(E, 'OWNER'), FW, { now: NOW }))).toMatchObject({
            status: 'NOT_ASSESSED',
            reason: 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK',
        });
    });

    it('a tenant whose evidence never lapses is NO_GAPS', async () => {
        expect(enabled(await getFrameworkEvidenceGaps(ctxAs(D, 'OWNER'), FW, { now: NOW }))).toMatchObject({
            status: 'NO_GAPS',
            truncated: false,
            controls: [],
            requirements: [],
        });
    });

    it('a cut read is INCOMPLETE, names the read and its limit, and claims nothing', async () => {
        const r = enabled(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW, caps: { evidence: 2 } }));
        expect(r).toEqual(
            expect.objectContaining({ status: 'INCOMPLETE', truncated: true, truncatedReads: ['evidence'], cap: 2 }),
        );
        expect(r).not.toHaveProperty('controls');
        expect(r).not.toHaveProperty('requirements');
        // At the fixture size the same read is whole.
        const whole = enabled(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW, caps: { evidence: 3 } }));
        expect(whole.status).toBe('GAPS');
    });

    it('moves no coverage figure', async () => {
        const before = await computeCoverage(ctxAs(A, 'OWNER'), FW);
        await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW });
        expect(await computeCoverage(ctxAs(A, 'OWNER'), FW)).toEqual(before);
    });
});
