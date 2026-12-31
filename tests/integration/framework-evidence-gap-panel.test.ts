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
 *     lapses; a control that keeps its evidence is absent, and so is a mapped
 *     requirement such a control is linked to; another tenant's losing control
 *     on the same requirement never appears.
 *   - Zero is never complete: a tenant with no current evidence, and a tenant
 *     whose only current evidence is on another framework, are NOT_ASSESSED; a
 *     tenant whose evidence never lapses is NO_GAPS.
 *   - Evidence due for review is its own list, and NO_GAPS needs it empty. A
 *     review of the same evidence takes no control off it; new evidence does.
 *   - A framework held in two rows lists each obligation once, under the
 *     requested row's own code, and drops what only the other row declares.
 *   - A control marked not applicable is left out, per framework, and a
 *     framework whose only evidenced control is, is NOT_ASSESSED.
 *   - A cut read is INCOMPLETE, names the read and its limit, claims nothing
 *     and leaves a warning in the log.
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
import { ISO27001_FAMILY_URN } from '@/app-layer/domain/framework-representation';
import { logger } from '@/lib/observability/logger';
import { reviewEvidence } from '@/app-layer/usecases/evidence';
import { runEvidenceStaleReviewSweep } from '@/app-layer/usecases/evidence-stale-review-sweep';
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
const F = `egpanel-f-${SUITE}`; // evidence due for review
const G = `egpanel-g-${SUITE}`; // links on both rows of one framework
const H = `egpanel-h-${SUITE}`; // controls marked not applicable
const I = `egpanel-i-${SUITE}`; // evidence reviewed again, then replaced
const TENANTS = [A, B, C, D, E, F, G, H, I];
const FW = `EGPANEL-FW-${SUITE}`;
const SRC = `EGPANEL-SRC-${SUITE}`;
const SEED = `EGPANEL-ISO-${SUITE}`; // the installable row: 5.15
const LIB = `EGPANEL-ISO-LIB-${SUITE}`; // the library row: A.5.15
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

type Applicable = 'APPLICABLE' | 'NOT_APPLICABLE';
async function control(
    tenantId: string,
    code: string,
    requirements: Array<string | [requirementId: string, override: Applicable]>,
    applicability: Applicable = 'APPLICABLE',
) {
    const c = await prisma.control.create({
        data: { tenantId, code, name: `Control ${code}`, status: 'IMPLEMENTED', applicability },
    });
    for (const link of requirements) {
        const [requirementId, override] = typeof link === 'string' ? [link, null] : link;
        await prisma.controlRequirementLink.create({
            data: { tenantId, controlId: c.id, requirementId, applicability: override },
        });
    }
    ctrl[`${tenantId}:${code}`] = c.id;
    return c.id;
}

async function evidence(
    tenantId: string,
    title: string,
    controlIds: string[],
    retentionUntil: Date | null,
    nextReviewDate: Date | null = null,
) {
    const e = await prisma.evidence.create({
        data: { tenantId, type: 'TEXT', title, status: 'APPROVED', retentionUntil, nextReviewDate },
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
    const mk = async (key: string, codes: string[], sourceUrn = `urn:egpanel:${key}`) => {
        const fw = await prisma.framework.create({
            data: { key, name: key, version: '1', kind: 'INDUSTRY_STANDARD', sourceUrn },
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
    const fw = await mk(FW, ['R.1', 'R.2', 'R.3', 'R.4']);
    const src = await mk(SRC, ['S.1', 'S.2']);
    const set = await prisma.requirementMappingSet.create({
        data: { sourceFrameworkId: src.id, targetFrameworkId: fw.id, name: `EGPANEL ${SUITE}` },
    });
    for (const code of ['R.2', 'R.4']) {
        await prisma.requirementMapping.create({
            data: {
                mappingSetId: set.id,
                sourceRequirementId: req[`${SRC}:S.1`],
                targetRequirementId: req[`${FW}:${code}`],
                strength: 'INTERSECT',
            },
        });
    }
    // One framework in two rows; the mappings land on the library one.
    await mk(SEED, ['5.15', '5.16', '5.17'], ISO27001_FAMILY_URN);
    const lib = await mk(LIB, ['A.5.15', 'A.5.16', 'A.5.17', 'A.9.99'], ISO27001_FAMILY_URN);
    const toLib = await prisma.requirementMappingSet.create({
        data: { sourceFrameworkId: src.id, targetFrameworkId: lib.id, name: `EGPANEL LIB ${SUITE}` },
    });
    for (const code of ['A.5.15', 'A.5.16', 'A.9.99']) {
        await prisma.requirementMapping.create({
            data: {
                mappingSetId: toLib.id,
                sourceRequirementId: req[`${SRC}:S.2`],
                targetRequirementId: req[`${LIB}:${code}`],
                strength: 'EQUAL',
            },
        });
    }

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
    for (const tenantId of [C, D, E, F, G, H, I]) {
        await prisma.tenantSecuritySettings.create({ data: { tenantId, evidenceGapPanelEnabled: true } });
    }

    const lapses = new Date(NOW.getTime() + 10 * DAY);
    // ── A ──
    const a1 = await control(A, 'A1', [req[`${FW}:R.1`]]); // DIRECT gap on R.1
    const a2 = await control(A, 'A2', [req[`${SRC}:S.1`]]); // INHERITED gap on R.4 through S.1; R.2 has A3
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
    // ── F: nothing lapses, but one control rests on evidence due for review ──
    const f1 = await control(F, 'F1', [req[`${FW}:R.1`]]);
    const f2 = await control(F, 'F2', [req[`${FW}:R.3`]]);
    await evidence(F, 'f1 scan result', [f1], null, lapses);
    await evidence(F, 'f2 kept', [f2], null);
    // ── G: one obligation reached on both rows ──
    const g1 = await control(G, 'G1', [req[`${SEED}:5.15`]]); // linked on the seed row
    const g2 = await control(G, 'G2', [req[`${SRC}:S.2`]]); // mapped onto the library row
    const g3 = await control(G, 'G3', [req[`${LIB}:A.5.17`]]); // linked on the library row
    // Out of scope on the requested row; its other link does not say so.
    const g4 = await control(G, 'G4', [[req[`${SEED}:5.17`], 'NOT_APPLICABLE'], req[`${LIB}:A.5.17`]]);
    await evidence(G, 'g lapses', [g1, g2, g3, g4], lapses);
    // ── H: not applicable, for one framework and altogether ──
    const h1 = await control(H, 'H1', [[req[`${FW}:R.1`], 'NOT_APPLICABLE'], req[`${SRC}:S.1`]]);
    const h2 = await control(H, 'H2', [req[`${SEED}:5.15`]], 'NOT_APPLICABLE');
    await evidence(H, 'h lapses', [h1, h2], lapses);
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

        // S.1 maps onto R.2 as well, but A3 is linked to R.2 and keeps its
        // evidence, so R.2 is not listed (until 2026-12-24 it was).
        expect(r.requirements.map((x) => [x.code, x.via, x.impact])).toEqual([
            ['R.1', 'DIRECT', 'FULL'],
            ['R.4', 'INHERITED', 'PARTIAL'],
        ]);
        const [r1, r4] = r.requirements;
        expect(r1.title).toBe(`${FW} R.1 title`);
        expect(r1.controlIds).toEqual([ctrl[`${A}:A1`]]);
        expect(r1.witness).toMatchObject({ controlId: ctrl[`${A}:A1`], linkedRequirementId: req[`${FW}:R.1`] });
        expect(r4.controlIds).toEqual([ctrl[`${A}:A2`]]);
        expect(r4.witness.mapping?.strength).toBe('INTERSECT');
        expect(r4.witness.linkedRequirementId).toBe(req[`${SRC}:S.1`]);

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

    it('evidence due for review is listed apart, and the framework never reads "no evidence gap"', async () => {
        const r = enabled(await getFrameworkEvidenceGaps(ctxAs(F, 'OWNER'), FW, { now: NOW }));
        if (r.status !== 'REVIEW_DUE') throw new Error(`expected REVIEW_DUE, got ${r.status}`);
        expect([r.controls, r.requirements]).toEqual([[], []]);
        expect(r.reviewDue.controls.map((c) => c.code)).toEqual(['F1']);
        expect(r.reviewDue.controls[0].evidence).toEqual([
            expect.objectContaining({ title: 'f1 scan result', cause: 'REVIEW_DUE' }),
        ]);
        expect(r.reviewDue.requirements.map((x) => [x.code, x.via, x.controlIds])).toEqual([
            ['R.1', 'DIRECT', [ctrl[`${F}:F1`]]],
        ]);
    });

    it('reviewing the same evidence takes no control off that list; new evidence does', async () => {
        // What the panel and the help page say. If approval ever moves the
        // review date, this fails and their text has to change with it.
        const reviewDate = new Date(NOW.getTime() + 10 * DAY);
        const i1 = await control(I, 'I1', [req[`${FW}:R.1`]]);
        const id = await evidence(I, 'i1 dated through the API', [i1], null, reviewDate);
        const status = async () => enabled(await getFrameworkEvidenceGaps(ctxAs(I, 'OWNER'), FW, { now: NOW })).status;
        const item = () =>
            prisma.evidence.findUniqueOrThrow({ where: { id }, select: { status: true, nextReviewDate: true } });
        expect(await status()).toBe('REVIEW_DUE');

        // Before the date it cannot be sent for review at all.
        await expect(reviewEvidence(ctxAs(I, 'EDITOR'), id, { action: 'SUBMITTED' })).rejects.toMatchObject({
            status: 400,
        });

        // After it, a full review leaves the date where it was …
        await runEvidenceStaleReviewSweep({ tenantId: I, now: new Date(reviewDate.getTime() + DAY) });
        expect((await item()).status).toBe('NEEDS_REVIEW');
        await reviewEvidence(ctxAs(I, 'EDITOR'), id, { action: 'SUBMITTED' });
        await reviewEvidence(ctxAs(I, 'ADMIN'), id, { action: 'APPROVED' });
        expect(await item()).toEqual({ status: 'APPROVED', nextReviewDate: reviewDate });
        expect(await status()).toBe('REVIEW_DUE');
        // … so the next day's sweep takes it out again.
        await runEvidenceStaleReviewSweep({ tenantId: I, now: new Date(reviewDate.getTime() + 2 * DAY) });
        expect((await item()).status).toBe('NEEDS_REVIEW');

        await prisma.evidence.update({ where: { id }, data: { status: 'APPROVED' } });
        await evidence(I, 'i1 new', [i1], null);
        expect(await status()).toBe('NO_GAPS');
    });

    it('a framework held in two rows lists each obligation once, under the requested row', async () => {
        const id = (code: string) => ctrl[`${G}:${code}`];
        const r = enabled(await getFrameworkEvidenceGaps(ctxAs(G, 'OWNER'), SEED, { now: NOW }));
        if (r.status !== 'GAPS') throw new Error(`expected GAPS, got ${r.status}`);
        // 5.15 is linked on the seed row (G1) and mapped on the library row
        // (G2); 5.16 only mapped; 5.17 linked on the library row only (G3).
        // A.9.99 exists only in the library row, so it is not listed at all.
        // Linked rows come before mapped ones, so 5.16 is last.
        expect(r.requirements.map((x) => [x.frameworkKey, x.code, x.requirementId, x.via, x.controlIds])).toEqual([
            [SEED, '5.15', req[`${SEED}:5.15`], 'DIRECT', [id('G1'), id('G2')].sort()],
            [SEED, '5.17', req[`${SEED}:5.17`], 'DIRECT', [id('G3')]],
            [SEED, '5.16', req[`${SEED}:5.16`], 'INHERITED', [id('G2')]],
        ]);
        expect(r.requirements[0].witness.controlId).toBe(id('G1'));
        expect(r.requirements[2]).toMatchObject({
            title: `${SEED} 5.16 title`,
            witness: { linkedRequirement: { frameworkKey: SRC, code: 'S.2' }, mapping: { strength: 'EQUAL' } },
        });
        expect(r.controls.map((c) => c.code).sort()).toEqual(['G1', 'G2', 'G3']);
    });

    it('a control is left out of the framework it is not applicable to, and kept on another', async () => {
        const src = enabled(await getFrameworkEvidenceGaps(ctxAs(H, 'OWNER'), SRC, { now: NOW }));
        if (src.status !== 'GAPS') throw new Error(`expected GAPS, got ${src.status}`);
        expect(src.requirements.map((x) => [x.code, x.controlIds])).toEqual([['S.1', [ctrl[`${H}:H1`]]]]);

        // H1's only link here says not applicable, and S.1 maps onto R.2 and R.4: the
        // mappings do not bring it back. Nothing else is evidenced here.
        expect(enabled(await getFrameworkEvidenceGaps(ctxAs(H, 'OWNER'), FW, { now: NOW }))).toMatchObject({
            status: 'NOT_ASSESSED',
            reason: 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK',
        });
        // H2 is not applicable anywhere.
        expect(enabled(await getFrameworkEvidenceGaps(ctxAs(H, 'OWNER'), SEED, { now: NOW }))).toMatchObject({
            status: 'NOT_ASSESSED',
            reason: 'NO_CURRENT_EVIDENCE_ON_FRAMEWORK',
        });
    });

    it('a cut read is INCOMPLETE, names the read and its limit, claims nothing, and is logged', async () => {
        const warn = jest.spyOn(logger, 'warn');
        const r = enabled(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW, caps: { evidence: 2 } }));
        expect(r).toEqual(
            expect.objectContaining({ status: 'INCOMPLETE', truncated: true, truncatedReads: ['evidence'], cap: 2 }),
        );
        expect(r).not.toHaveProperty('controls');
        expect(r).not.toHaveProperty('requirements');
        expect(warn).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({ tenantId: A, frameworkKey: FW, truncatedReads: ['evidence'], cap: 2 }),
        );
        warn.mockClear();
        // At the fixture size the same read is whole.
        const whole = enabled(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW, caps: { evidence: 3 } }));
        expect(whole.status).toBe('GAPS');
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
        // The framework's own requirement list is a read like any other.
        expect(
            enabled(await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW, caps: { familyRequirements: 2 } })),
        ).toMatchObject({ status: 'INCOMPLETE', truncatedReads: ['familyRequirements'], cap: 2 });
    });

    it('moves no coverage figure', async () => {
        const before = await computeCoverage(ctxAs(A, 'OWNER'), FW);
        await getFrameworkEvidenceGaps(ctxAs(A, 'OWNER'), FW, { now: NOW });
        expect(await computeCoverage(ctxAs(A, 'OWNER'), FW)).toEqual(before);
    });
});
