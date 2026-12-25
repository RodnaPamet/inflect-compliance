/**
 * The evidence-gap projection (F0′ fixtures + F1′ measurements) against a real
 * database. `docs/reasoning/ROADMAP.md` is the plan; the note is
 * `docs/implementation-notes/2026-12-13-evidence-gap-projection.md`.
 *
 * Four tenants:
 *   T1  the rich fixture — every evidence shape the roadmap names, direct
 *       links, inherited routes of all five strengths (one RELATED-only), a
 *       retired mapping, a control held on the SEED twin of the source
 *       framework, an N/A control, a control linked to nothing, a deleted
 *       control.
 *   T2  another tenant, holding a losing control on the same requirement the
 *       T1 fixture uses: it must never appear in T1's answer.
 *   T3  controls and no evidence: NOT_ASSESSED, never "no gaps".
 *   T4  evidence that never lapses: COMPLETE and empty.
 *   T5  evidence with a review date: due inside the window, exactly at the
 *       horizon, already past, beside an item with none, beside one retention
 *       archives, and on an N/A control.
 *
 * The clock is frozen (Date only) for every call that reads `new Date()`
 * itself: the coverage loaders, the readiness report and the inherited
 * mapping window. The projection, the sweep and the expiry monitor all take
 * `now` explicitly.
 *
 * ORDER MATTERS: the last tests run the real retention and stale-review
 * sweeps, which change rows. Everything before it reads the fixtures as created.
 */
import { MembershipStatus, Role } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prisma } from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole } from '@/lib/permissions';
import {
    computeCoverage,
    computeInheritedCoverage,
    generateReadinessReport,
} from '@/app-layer/usecases/framework';
import { runEvidenceRetentionSweep } from '@/app-layer/jobs/retention';
import { runEvidenceStaleReviewSweep } from '@/app-layer/usecases/evidence-stale-review-sweep';
import { runEvidenceExpiryMonitor } from '@/app-layer/jobs/evidence-expiry-monitor';
import {
    projectEvidenceGaps,
    type EvidenceGapProjection,
} from '@/app-layer/services/evidence-gap-projection';
import type { RequestContext } from '@/app-layer/types';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const DAY = 86_400_000;
const NOW = new Date('2027-01-15T12:00:00.000Z');
const HORIZON_DAYS = 30;
const B = new Date(NOW.getTime() + HORIZON_DAYS * DAY);
const days = (n: number) => new Date(B.getTime() + n * DAY);

const T1 = 'egp-tenant-1';
const T2 = 'egp-tenant-2';
const T3 = 'egp-tenant-3';
const T4 = 'egp-tenant-4';
const T5 = 'egp-tenant-5';
const TENANTS = [T1, T2, T3, T4, T5];
const FW = { OWN: 'EGP-OWN', SRC_LIB: 'EGP-SRC-LIB', SRC_SEED: 'EGP-SRC', TGT: 'EGP-TGT' } as const;
const FRAMEWORK_KEYS = Object.values(FW);

const userIds: Record<string, string> = {};
const controlIds: Record<string, string> = {};
const codeById: Record<string, string> = {};
const req: Record<string, string> = {};

const ctxFor = (tenantId: string, overrides: Partial<RequestContext> = {}) =>
    makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: userIds[tenantId], ...overrides });

/** Freeze `new Date()` (and only it). */
async function at<T>(instant: Date, fn: () => Promise<T>): Promise<T> {
    jest.useFakeTimers({
        now: instant,
        doNotFake: [
            'nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
            'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance',
        ],
    });
    try {
        return await fn();
    } finally {
        jest.useRealTimers();
    }
}

async function control(
    tenantId: string,
    code: string,
    links: string[],
    extra: { applicability?: 'NOT_APPLICABLE'; deleted?: boolean } = {},
): Promise<string> {
    const c = await prisma.control.create({
        data: {
            tenantId,
            code,
            name: `Control ${code}`,
            status: 'IMPLEMENTED',
            applicability: extra.applicability ?? 'APPLICABLE',
            deletedAt: extra.deleted ? new Date('2026-01-01T00:00:00Z') : null,
        },
    });
    for (const requirementId of links) {
        await prisma.controlRequirementLink.create({ data: { tenantId, controlId: c.id, requirementId } });
    }
    controlIds[`${tenantId}:${code}`] = c.id;
    codeById[c.id] = code;
    return c.id;
}

async function evidence(
    tenantId: string,
    title: string,
    controls: string[],
    fields: {
        status?: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
        retentionUntil?: Date | null;
        expiredAt?: Date | null;
        nextReviewDate?: Date | null;
        isArchived?: boolean;
        deleted?: boolean;
    },
): Promise<string> {
    const e = await prisma.evidence.create({
        data: {
            tenantId,
            type: 'TEXT',
            title,
            status: fields.status ?? 'APPROVED',
            retentionUntil: fields.retentionUntil ?? null,
            expiredAt: fields.expiredAt ?? null,
            nextReviewDate: fields.nextReviewDate ?? null,
            isArchived: fields.isArchived ?? false,
            deletedAt: fields.deleted ? new Date('2026-06-01T00:00:00Z') : null,
        },
    });
    for (const controlId of controls) {
        await prisma.evidenceControlLink.create({ data: { tenantId, evidenceId: e.id, controlId } });
    }
    return e.id;
}

async function clearOwnRows(): Promise<void> {
    // Raw deletes: Evidence and Control are soft-delete models, and the app
    // client turns a `deleteMany` on them into an update.
    for (const table of ['EvidenceControlLink', 'Evidence', 'ControlRequirementLink', 'Control']) {
        await prisma.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    }
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({
        where: { emailHash: { in: TENANTS.map((tid) => hashForLookup(`owner@${tid}.test`)) } },
    });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    const fws = await prisma.framework.findMany({ where: { key: { in: FRAMEWORK_KEYS } }, select: { id: true } });
    const fwIds = fws.map((f) => f.id);
    await prisma.requirementMappingSet.deleteMany({ where: { sourceFrameworkId: { in: fwIds } } });
    await prisma.frameworkRequirement.deleteMany({ where: { frameworkId: { in: fwIds } } });
    await prisma.framework.deleteMany({ where: { id: { in: fwIds } } });
}

/** Every coverage output this projection must never move, read at NOW. */
async function coverageOutputs(tenantId: string) {
    return at(NOW, async () => {
        const ctx = ctxFor(tenantId);
        const out: Record<string, unknown> = {};
        for (const key of FRAMEWORK_KEYS) {
            out[`coverage:${key}`] = await computeCoverage(ctx, key);
            out[`readiness:${key}`] = await generateReadinessReport(ctx, key);
        }
        out[`inherited:${FW.TGT}`] = await computeInheritedCoverage(ctx, FW.TGT);
        return out;
    });
}

function complete(p: EvidenceGapProjection) {
    if (p.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${p.status}: ${JSON.stringify(p)}`);
    return p;
}

const lostCodes = (p: EvidenceGapProjection) => complete(p).controls.map((c) => codeById[c.controlId]).sort();

describeFn('evidence-gap projection (F0′ fixtures, F1′ measurements)', () => {
    beforeAll(async () => {
        await resetDatabase(prisma as never);
        await clearOwnRows();

        // ── Global catalogue: own framework, a source framework in TWO
        //    representations (library + seed twin, one family), a target. ──
        const mk = async (key: string, sourceUrn: string, codes: string[]) => {
            const fw = await prisma.framework.create({
                data: { key, name: key, version: '1', kind: 'INDUSTRY_STANDARD', sourceUrn },
            });
            for (const [i, code] of codes.entries()) {
                const r = await prisma.frameworkRequirement.create({
                    data: { frameworkId: fw.id, code, title: `${key} ${code}`, sortOrder: i },
                });
                req[`${key}:${code}`] = r.id;
            }
            return fw;
        };
        await mk(FW.OWN, 'urn:egp:own', ['O.1', 'O.2', 'O.3', 'O.4', 'O.5', 'O.6', 'O.7', 'O.8']);
        const srcLib = await mk(FW.SRC_LIB, 'urn:egp:src', ['S.1', 'S.2', 'S.3', 'S.4']);
        await mk(FW.SRC_SEED, 'urn:egp:src', ['S.1']);
        const tgt = await mk(FW.TGT, 'urn:egp:tgt', ['T.1', 'T.2', 'T.3', 'T.4', 'T.5', 'T.6', 'T.7']);

        const set = await prisma.requirementMappingSet.create({
            data: { sourceFrameworkId: srcLib.id, targetFrameworkId: tgt.id, name: 'EGP SRC → TGT' },
        });
        const map = (s: string, t: string, strength: 'EQUAL' | 'SUPERSET' | 'SUBSET' | 'INTERSECT' | 'RELATED', validTo?: Date) =>
            prisma.requirementMapping.create({
                data: {
                    mappingSetId: set.id,
                    sourceRequirementId: req[`${FW.SRC_LIB}:${s}`],
                    targetRequirementId: req[`${FW.TGT}:${t}`],
                    strength,
                    validTo: validTo ?? null,
                },
            });
        await map('S.1', 'T.1', 'EQUAL');
        await map('S.1', 'T.2', 'RELATED');
        await map('S.2', 'T.3', 'INTERSECT');
        await map('S.2', 'T.6', 'SUPERSET');
        await map('S.2', 'T.7', 'SUBSET'); // the strength no live route carried before 2026-12-24
        await map('S.3', 'T.4', 'RELATED'); // a RELATED-only route
        await map('S.4', 'T.5', 'SUBSET', new Date(NOW.getTime() - DAY)); // retired before NOW

        for (const tenantId of TENANTS) {
            await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
            const email = `owner@${tenantId}.test`;
            const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({
                data: { tenantId, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE },
            });
            userIds[tenantId] = user.id;
        }

        // ── T1 ──
        const o = (c: string) => req[`${FW.OWN}:${c}`];
        const s = (c: string) => req[`${FW.SRC_LIB}:${c}`];
        const C1 = await control(T1, 'C1', [o('O.1'), req[`${FW.SRC_SEED}:S.1`]]); // seed twin → T.1, T.2
        const C2 = await control(T1, 'C2', [o('O.2')]);
        const C3 = await control(T1, 'C3', [o('O.3')]);
        const C4 = await control(T1, 'C4', [o('O.4')]);
        const C5 = await control(T1, 'C5', [o('O.5')]);
        const C6 = await control(T1, 'C6', [o('O.6')]);
        const C7 = await control(T1, 'C7', [o('O.7')]);
        const C8 = await control(T1, 'C8', [o('O.8'), s('S.4')]); // retired route only
        const C9 = await control(T1, 'C9', [s('S.3')]); // RELATED-only route
        const C10a = await control(T1, 'C10a', [s('S.2')]);
        const C10b = await control(T1, 'C10b', [s('S.2')]);
        const C11 = await control(T1, 'C11', [o('O.2')], { applicability: 'NOT_APPLICABLE' });
        const C12 = await control(T1, 'C12', []); // linked to no requirement
        const C13 = await control(T1, 'C13', [o('O.3')], { deleted: true });

        await evidence(T1, 'e1 lapses before the horizon', [C1], { retentionUntil: days(-1) });
        await evidence(T1, 'e2 retention exactly at the horizon', [C2], { retentionUntil: B });
        await evidence(T1, 'e3 lapses after the horizon', [C3], { retentionUntil: days(1) });
        await evidence(T1, 'e4a one of two, lapses', [C4], { retentionUntil: days(-5) });
        await evidence(T1, 'e4b one of two, kept', [C4], { retentionUntil: null });
        await evidence(T1, 'e5 unapproved', [C5], { status: 'DRAFT', retentionUntil: days(-1) });
        await evidence(T1, 'e6 archived', [C6], { isArchived: true });
        await evidence(T1, 'e7 soft-deleted', [C7], { deleted: true });
        await evidence(T1, 'e8 expiry stamp inside the window', [C8], { expiredAt: new Date(NOW.getTime() + 10 * DAY) });
        await evidence(T1, 'e9 retention already past, not yet swept', [C9], { retentionUntil: new Date(NOW.getTime() - 2 * DAY) });
        await evidence(T1, 'e10 shared by two controls, lapses', [C10a, C10b], { retentionUntil: days(-1) });
        await evidence(T1, 'e3b keeps C10b supported', [C10b], { retentionUntil: null });
        await evidence(T1, 'e11 on an N/A control, lapses', [C11], { retentionUntil: days(-1) });
        await evidence(T1, 'e12 on an unlinked control, lapses', [C12], { retentionUntil: days(-1) });
        await evidence(T1, 'e13 on a deleted control, lapses', [C13], { retentionUntil: days(-1) });

        // ── T2: another tenant's losing control on the same requirement ──
        const X1 = await control(T2, 'X1', [s('S.1')]);
        await evidence(T2, 'x1 lapses', [X1], { retentionUntil: days(-3) });

        // ── T3: controls, no evidence ──
        await control(T3, 'Y1', [o('O.1')]);

        // ── T4: evidence that never lapses ──
        const Z1 = await control(T4, 'Z1', [o('O.1')]);
        await evidence(T4, 'z1 kept', [Z1], { retentionUntil: null });

        // ── T5: review dates ──
        const inTen = new Date(NOW.getTime() + 10 * DAY);
        const R1 = await control(T5, 'R1', [o('O.1')]);
        const R2 = await control(T5, 'R2', [o('O.2')]);
        const R3 = await control(T5, 'R3', [o('O.3')]);
        const R4 = await control(T5, 'R4', [o('O.4')]);
        const R5 = await control(T5, 'R5', [o('O.5'), s('S.1')]);
        const R6 = await control(T5, 'R6', [o('O.6')]);
        const R7 = await control(T5, 'R7', [o('O.7')], { applicability: 'NOT_APPLICABLE' });
        await evidence(T5, 'r1 review due in ten days', [R1], { nextReviewDate: inTen });
        await evidence(T5, 'r2 review due exactly at the horizon', [R2], { nextReviewDate: B });
        await evidence(T5, 'r3a review due', [R3], { nextReviewDate: inTen });
        await evidence(T5, 'r3b no review date', [R3], {});
        await evidence(T5, 'r4 archived, and due for review before that', [R4], { retentionUntil: days(-1), nextReviewDate: inTen });
        await evidence(T5, 'r5a archived', [R5], { retentionUntil: days(-1) });
        await evidence(T5, 'r5b review due', [R5], { nextReviewDate: inTen });
        await evidence(T5, 'r6 review already past, not yet swept', [R6], { nextReviewDate: new Date(NOW.getTime() - DAY / 2) });
        await evidence(T5, 'r7 on an N/A control, review due', [R7], { nextReviewDate: inTen });
    });

    afterAll(async () => {
        jest.useRealTimers();
        await clearOwnRows();
        await resetDatabase(prisma as never);
        await prisma.$disconnect();
    });

    // ─── F0′ ─────────────────────────────────────────────────────────

    it('records today\'s coverage outputs, and the projection does not move them', async () => {
        const before = await coverageOutputs(T1);

        // Today's outputs, reviewed: evidence plays no part in coverage; the
        // readiness report lists the three controls without qualifying evidence.
        const readinessOwn = before[`readiness:${FW.OWN}`] as Awaited<ReturnType<typeof generateReadinessReport>>;
        expect(readinessOwn.controlsMissingEvidence.map((c) => c.code).sort()).toEqual(['C5', 'C6', 'C7']);
        expect(readinessOwn.notApplicableControls.map((c) => c.code)).toEqual(['C11']);
        const coverageOwn = before[`coverage:${FW.OWN}`] as Awaited<ReturnType<typeof computeCoverage>>;
        expect({ mapped: coverageOwn.mapped, total: coverageOwn.total }).toEqual({ mapped: 8, total: 8 });
        const inherited = before[`inherited:${FW.TGT}`] as Awaited<ReturnType<typeof computeInheritedCoverage>>;
        expect(inherited.summary).toEqual({ direct: 0, partiallyCovered: 4, reviewNeeded: 2, notCovered: 1 });
        expect(inherited.truncated).toBe(false);

        for (const tenantId of TENANTS) {
            await projectEvidenceGaps(ctxFor(tenantId), { horizonDays: HORIZON_DAYS, now: NOW });
        }
        const after = await coverageOutputs(T1);
        expect(after).toEqual(before);
    });

    it('fails closed without the evidence or the framework read permission', async () => {
        const owner = getPermissionsForRole('OWNER');
        const noEvidence = ctxFor(T1, { appPermissions: { ...owner, evidence: { ...owner.evidence, view: false } } });
        const noFrameworks = ctxFor(T1, { appPermissions: { ...owner, frameworks: { ...owner.frameworks, view: false } } });
        await expect(projectEvidenceGaps(noEvidence, { horizonDays: 30, now: NOW })).rejects.toThrow(/view evidence/);
        await expect(projectEvidenceGaps(noFrameworks, { horizonDays: 30, now: NOW })).rejects.toThrow(/view frameworks/);
        // A read-only role holds both and gets the same answer as the owner.
        const reader = await projectEvidenceGaps(makeRequestContext('READER', { tenantId: T1, tenantSlug: T1, userId: userIds[T1] }), {
            horizonDays: HORIZON_DAYS,
            now: NOW,
        });
        expect(lostCodes(reader)).toEqual(lostCodes(await projectEvidenceGaps(ctxFor(T1), { horizonDays: HORIZON_DAYS, now: NOW })));
    });

    it('refuses a horizon that is not a whole number of days in range', async () => {
        for (const horizonDays of [0, -1, 1.5, 3651]) {
            await expect(projectEvidenceGaps(ctxFor(T1), { horizonDays, now: NOW })).rejects.toThrow(/horizonDays/);
        }
    });

    // ─── F1′ ─────────────────────────────────────────────────────────

    it('names the controls that lose their last support, and only those', async () => {
        const p = complete(await projectEvidenceGaps(ctxFor(T1), { horizonDays: HORIZON_DAYS, now: NOW }));

        // C2 (retention exactly at the horizon — the sweep is strict), C3, C4
        // (one of two lapses), C10b (keeps e3b) stay supported; C5/C6/C7 were
        // never supported; C13 is deleted.
        expect(lostCodes(p)).toEqual(['C1', 'C10a', 'C11', 'C12', 'C8', 'C9']);
        expect(p.counts).toEqual({ supportedNow: 10, supportedAtHorizon: 4, qualifyingEvidenceNow: 12 });
        expect(p.keptControlIds.map((id) => codeById[id]).sort()).toEqual(['C10b', 'C2', 'C3', 'C4']);

        // Soonest first: C9's retention has passed, C8's stamp is ten days out,
        // the other four lapse on one day and go by code.
        expect(p.controls.map((c) => [codeById[c.controlId], c.lapsesAt])).toEqual([
            ['C9', new Date(NOW.getTime() - 2 * DAY).toISOString()],
            ['C8', new Date(NOW.getTime() + 10 * DAY).toISOString()],
            ...['C1', 'C10a', 'C11', 'C12'].map((code) => [code, days(-1).toISOString()]),
        ]);

        const byCode = Object.fromEntries(p.controls.map((c) => [codeById[c.controlId], c]));
        expect(byCode.C8.evidence.map((e) => e.cause)).toEqual(['EXPIRY']);
        expect(byCode.C9.evidence.map((e) => e.cause)).toEqual(['RETENTION_SWEEP']);
        expect(byCode.C10a.supportNow).toBe(1);
        // The witness names the evidence and the link behind the control.
        for (const c of p.controls) {
            expect(c.evidence).toHaveLength(c.supportNow);
            for (const e of c.evidence) {
                const link = await prisma.evidenceControlLink.findUniqueOrThrow({ where: { id: e.linkId } });
                expect([link.evidenceId, link.controlId, link.tenantId]).toEqual([e.evidenceId, c.controlId, T1]);
            }
        }
    });

    // C11 is marked not applicable: it loses its evidence, and reaches no
    // requirement (owner decision 2026-12-24; it reached O.2 before that).
    it('names the requirements they reach, directly and through live mappings, each with a witness', async () => {
        const p = complete(await projectEvidenceGaps(ctxFor(T1), { horizonDays: HORIZON_DAYS, now: NOW }));
        const rows = p.requirements.map((r) => [
            r.frameworkKey,
            r.code,
            r.via,
            r.controlIds.map((id) => codeById[id]).sort().join(','),
            r.witness.mapping?.strength ?? '-',
        ]);
        expect(rows).toEqual([
            [FW.SRC_SEED, 'S.1', 'DIRECT', 'C1', '-'],
            [FW.SRC_LIB, 'S.2', 'DIRECT', 'C10a', '-'],
            [FW.SRC_LIB, 'S.3', 'DIRECT', 'C9', '-'],
            [FW.SRC_LIB, 'S.4', 'DIRECT', 'C8', '-'],
            [FW.OWN, 'O.1', 'DIRECT', 'C1', '-'],
            [FW.OWN, 'O.8', 'DIRECT', 'C8', '-'],
            [FW.TGT, 'T.1', 'INHERITED', 'C1', 'EQUAL'],
            [FW.TGT, 'T.2', 'INHERITED', 'C1', 'RELATED'],
            [FW.TGT, 'T.3', 'INHERITED', 'C10a', 'INTERSECT'],
            [FW.TGT, 'T.4', 'INHERITED', 'C9', 'RELATED'],
            [FW.TGT, 'T.6', 'INHERITED', 'C10a', 'SUPERSET'],
            [FW.TGT, 'T.7', 'INHERITED', 'C10a', 'SUBSET'],
        ].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])));

        // Witnesses are real rows: the link, and for an inherited route a
        // mapping edge from the linked requirement's family onto the target.
        for (const r of p.requirements) {
            const link = await prisma.controlRequirementLink.findUniqueOrThrow({ where: { id: r.witness.linkId } });
            expect([link.controlId, link.requirementId, link.tenantId]).toEqual([r.witness.controlId, r.witness.linkedRequirementId, T1]);
            if (r.via === 'DIRECT') {
                expect(link.requirementId).toBe(r.requirementId);
            } else {
                const m = await prisma.requirementMapping.findUniqueOrThrow({ where: { id: r.witness.mapping!.id } });
                expect(m.targetRequirementId).toBe(r.requirementId);
                expect(String(m.strength)).toBe(r.witness.mapping!.strength);
                expect(m.validTo).toBeNull();
            }
        }
    });

    it('keeps another tenant out, and says when there is nothing to assess', async () => {
        const p1 = complete(await projectEvidenceGaps(ctxFor(T1), { horizonDays: HORIZON_DAYS, now: NOW }));
        const t1Ids = new Set(Object.entries(controlIds).filter(([k]) => k.startsWith(`${T1}:`)).map(([, v]) => v));
        for (const c of p1.controls) expect(t1Ids.has(c.controlId)).toBe(true);
        for (const r of p1.requirements) for (const id of r.controlIds) expect(t1Ids.has(id)).toBe(true);

        expect(lostCodes(await projectEvidenceGaps(ctxFor(T2), { horizonDays: HORIZON_DAYS, now: NOW }))).toEqual(['X1']);

        const p3 = await projectEvidenceGaps(ctxFor(T3), { horizonDays: HORIZON_DAYS, now: NOW });
        expect(p3).toMatchObject({ status: 'NOT_ASSESSED', reason: 'NO_QUALIFYING_EVIDENCE', truncated: false });

        const p4 = complete(await projectEvidenceGaps(ctxFor(T4), { horizonDays: HORIZON_DAYS, now: NOW }));
        expect(p4.controls).toEqual([]);
        expect(p4.requirements).toEqual([]);
        expect(p4.counts.supportedNow).toBe(1);
    });

    it('lists apart the controls whose evidence falls due for review, and calls none of them a loss', async () => {
        const p = complete(await projectEvidenceGaps(ctxFor(T5), { horizonDays: HORIZON_DAYS, now: NOW }));
        expect(lostCodes(p)).toEqual(['R4']);
        expect(p.controls[0].evidence.map((e) => e.cause)).toEqual(['RETENTION_SWEEP']);

        const due = Object.fromEntries(p.reviewDue.controls.map((c) => [codeById[c.controlId], c.evidence.map((e) => e.cause).sort()]));
        expect(due).toEqual({ R1: ['REVIEW_DUE'], R5: ['RETENTION_SWEEP', 'REVIEW_DUE'], R6: ['REVIEW_DUE'], R7: ['REVIEW_DUE'] });

        const reached = p.reviewDue.requirements.map((r) => [r.code, r.via, r.controlIds.map((id) => codeById[id]).join(',')]);
        expect(reached).toEqual(
            expect.arrayContaining([
                ['O.1', 'DIRECT', 'R1'],
                ['O.5', 'DIRECT', 'R5'],
                ['O.6', 'DIRECT', 'R6'],
                ['S.1', 'DIRECT', 'R5'],
                ['T.1', 'INHERITED', 'R5'],
            ]),
        );
        expect(reached.map(([code]) => code)).not.toContain('O.7'); // R7 is N/A
        expect(p.keptControlIds.map((id) => codeById[id]).sort()).toEqual(['R2', 'R3']);
        // R4's item counts until its review date, not until the later archive date.
        expect(p.controls[0].lapsesAt).toBe(new Date(NOW.getTime() + 10 * DAY).toISOString());
        // R5 rests on two items: the first to lapse is listed first, the last one is when it runs out.
        const r5 = p.reviewDue.controls.find((c) => codeById[c.controlId] === 'R5')!;
        expect(r5.evidence.map((e) => e.cause)).toEqual(['REVIEW_DUE', 'RETENTION_SWEEP']);
        expect(r5.lapsesAt).toBe(days(-1).toISOString());

        // The losses' requirements are theirs alone.
        expect(p.requirements.map((r) => r.code)).toEqual(['O.4']);
    });

    it('completeness: a read past its cap is INCOMPLETE and claims no loss; at the cap it is whole', async () => {
        const run = (caps: Parameters<typeof projectEvidenceGaps>[1]['caps']) =>
            projectEvidenceGaps(ctxFor(T1), { horizonDays: HORIZON_DAYS, now: NOW, caps });

        // T1 has 12 qualifying items, 12 live links from them, and 6 live
        // mapping rows leaving the losing controls' requirement families.
        const cases: Array<[Parameters<typeof run>[0], string]> = [
            [{ evidence: 11 }, 'evidence'],
            [{ evidenceLinks: 11 }, 'evidenceLinks'],
            [{ requirementLinks: 3 }, 'requirementLinks'],
            [{ mappingEdges: 5 }, 'mappingEdges'],
            [{ familyRequirements: 2 }, 'familyRequirements'],
            [{ catalogue: 1 }, 'catalogue'],
        ];
        let incomplete = 0;
        for (const [caps, name] of cases) {
            const p = await run(caps);
            expect(p.status).toBe('INCOMPLETE');
            if (p.status !== 'INCOMPLETE') continue;
            expect(p.truncatedReads).toContain(name);
            expect(p.controls).toEqual([]);
            expect(p.requirements).toEqual([]);
            incomplete++;
        }
        for (const caps of [{ evidence: 12 }, { evidenceLinks: 12 }, { mappingEdges: 6 }]) {
            expect((await run(caps)).status).toBe('COMPLETE');
        }
        console.log(`[evidence-gap] completeness: ${incomplete} of ${cases.length} capped fixtures reported INCOMPLETE, 0 claimed a loss`);
    });

    it('benefit: the expiry monitor\'s evidence items against controls that actually lose support', async () => {
        const monitor = await runEvidenceExpiryMonitor({ tenantId: T1, windows: [HORIZON_DAYS], now: NOW });
        const p = complete(await projectEvidenceGaps(ctxFor(T1), { horizonDays: HORIZON_DAYS, now: NOW }));

        const flaggedEvidence = new Set(monitor.items.map((i) => i.entityId));
        const lossEvidence = new Set(p.controls.flatMap((c) => c.evidence.map((e) => e.evidenceId)));
        const flaggedWithoutLoss = [...flaggedEvidence].filter((id) => !lossEvidence.has(id)).length;
        const lossNotFlagged = [...lossEvidence].filter((id) => !flaggedEvidence.has(id)).length;

        expect(monitor.items).toHaveLength(9);
        expect(p.controls).toHaveLength(6);
        expect(p.requirements).toHaveLength(12);
        expect(flaggedWithoutLoss).toBe(4); // e2 (kept at B), e4a (C4 keeps e4b), e5 (never qualified), e13 (deleted control)
        expect(lossNotFlagged).toBe(1); // e8: an expiry stamp inside the window, which the monitor does not scan

        console.log(
            `[evidence-gap] benefit: monitor items ${monitor.items.length}, losing controls ${p.controls.length}, ` +
                `requirements reached ${p.requirements.length}, items with no loss ${flaggedWithoutLoss}, ` +
                `losses the monitor misses ${lossNotFlagged}`,
        );
    });

    it('prevalence (development statistic): share of assessed fixture tenants with any loss', async () => {
        let assessed = 0;
        let withLoss = 0;
        // T5 exists for the review dates; the figure stays the one the note records.
        for (const tenantId of TENANTS.filter((t) => t !== T5)) {
            const p = await projectEvidenceGaps(ctxFor(tenantId), { horizonDays: HORIZON_DAYS, now: NOW });
            if (p.status === 'NOT_ASSESSED') continue;
            assessed++;
            if (complete(p).controls.length > 0) withLoss++;
        }
        expect([withLoss, assessed]).toEqual([2, 3]);
        console.log(`[evidence-gap] prevalence: ${withLoss} of ${assessed} assessed fixture tenants (1 not assessed)`);
    });

    it('agrees with the existing loaders on which requirements each losing control reaches', async () => {
        const p = complete(await projectEvidenceGaps(ctxFor(T1), { horizonDays: HORIZON_DAYS, now: NOW }));
        const losing = new Set(p.controls.map((c) => codeById[c.controlId]));
        let mismatches = 0;
        let compared = 0;
        await at(NOW, async () => {
            // Inherited: the target-direction loader's routes, restricted to losing controls.
            const inh = await computeInheritedCoverage(ctxFor(T1), FW.TGT);
            const fromLoader = new Set<string>();
            for (const r of inh.requirements) {
                for (const route of r.routes) for (const c of route.controls) if (c.code && losing.has(c.code)) fromLoader.add(`${r.code}:${c.code}`);
            }
            const fromProjection = new Set<string>();
            for (const r of p.requirements.filter((x) => x.frameworkKey === FW.TGT)) {
                for (const id of r.controlIds) fromProjection.add(`${r.code}:${codeById[id]}`);
            }
            for (const k of new Set([...fromLoader, ...fromProjection])) {
                compared++;
                if (fromLoader.has(k) !== fromProjection.has(k)) mismatches++;
            }
            // Direct: the coverage report's control mappings, by family and code.
            for (const key of [FW.OWN, FW.SRC_LIB]) {
                const cov = await computeCoverage(ctxFor(T1), key);
                const loaderPairs = new Set(
                    // Coverage counts a link whatever its applicability; the projection leaves C11's out.
                    cov.controlMappings.filter((m) => m.controlCode && m.controlCode !== 'C11' && losing.has(m.controlCode)).map((m) => `${m.requirementCode}:${m.controlCode}`),
                );
                const family = key === FW.OWN ? [FW.OWN] : [FW.SRC_LIB, FW.SRC_SEED];
                const projectionPairs = new Set(
                    p.requirements
                        .filter((r) => r.via === 'DIRECT' && family.includes(r.frameworkKey as never))
                        .flatMap((r) => r.controlIds.map((id) => `${r.code}:${codeById[id]}`)),
                );
                for (const k of new Set([...loaderPairs, ...projectionPairs])) {
                    compared++;
                    if (loaderPairs.has(k) !== projectionPairs.has(k)) mismatches++;
                }
            }
        });
        expect(compared).toBeGreaterThan(0);
        expect(mismatches).toBe(0);
        console.log(`[evidence-gap] requirement reach vs existing loaders: ${compared} pairs compared, ${mismatches} mismatches`);
    });

    // ─── LAST: the oracles mutate the fixtures ──────────────────────

    it('correctness of the two classes: retention alone brings the losses, stale review then brings the rest', async () => {
        const p = complete(await projectEvidenceGaps(ctxFor(T5), { horizonDays: HORIZON_DAYS, now: NOW }));
        const missing = (instant: Date) =>
            at(instant, async () =>
                (await generateReadinessReport(ctxFor(T5), FW.OWN)).controlsMissingEvidence.map((c) => c.code).sort(),
            );
        const applicable = (codes: string[]) => codes.filter((c) => c !== 'R7').sort(); // readiness leaves N/A out

        expect(await missing(NOW)).toEqual([]);
        await runEvidenceRetentionSweep({ now: B, tenantId: T5 });
        expect(await missing(B)).toEqual(applicable(lostCodes(p)));
        await runEvidenceStaleReviewSweep({ now: B, tenantId: T5 });
        expect(await missing(B)).toEqual(
            applicable([...lostCodes(p), ...p.reviewDue.controls.map((c) => codeById[c.controlId])]),
        );
    });

    it('correctness: zero mismatches against the real sweep at B and the readiness report at B', async () => {
        const projections: Record<string, EvidenceGapProjection> = {};
        for (const tenantId of [T1, T2]) {
            projections[tenantId] = await projectEvidenceGaps(ctxFor(tenantId), { horizonDays: HORIZON_DAYS, now: NOW });
        }

        const readinessCodes = async (tenantId: string, instant: Date) =>
            at(instant, async () => {
                const missing = new Set<string>();
                const notApplicable = new Set<string>();
                for (const key of [FW.OWN, FW.SRC_LIB, FW.SRC_SEED]) {
                    const r = await generateReadinessReport(ctxFor(tenantId), key);
                    for (const c of r.controlsMissingEvidence) if (c.code) missing.add(c.code);
                    for (const c of r.notApplicableControls) if (c.code) notApplicable.add(c.code);
                }
                return { missing, notApplicable };
            });

        const before: Record<string, Awaited<ReturnType<typeof readinessCodes>>> = {};
        for (const tenantId of [T1, T2]) before[tenantId] = await readinessCodes(tenantId, NOW);

        // The real sweeps at B, per fixture tenant (scoped so it cannot touch
        // another suite's rows in a shared database).
        for (const tenantId of [T1, T2]) {
            await runEvidenceRetentionSweep({ now: B, tenantId });
            await runEvidenceStaleReviewSweep({ now: B, tenantId });
        }

        let compared = 0;
        let mismatches = 0;
        let outsidePopulation = 0;
        for (const tenantId of [T1, T2]) {
            const after = await readinessCodes(tenantId, B);
            const newlyMissing = [...after.missing].filter((c) => !before[tenantId].missing.has(c));
            const regained = [...before[tenantId].missing].filter((c) => !after.missing.has(c));
            const projected = lostCodes(projections[tenantId]);

            // Controls the readiness report cannot see: N/A everywhere, or
            // linked to no requirement of these frameworks.
            const linked = await prisma.controlRequirementLink.findMany({
                where: { tenantId, control: { deletedAt: null } },
                select: { control: { select: { code: true } } },
            });
            const linkedCodes = new Set(linked.map((l) => l.control.code));
            const seen = (code: string) => linkedCodes.has(code) && !after.notApplicable.has(code);

            for (const code of new Set([...newlyMissing, ...projected])) {
                if (!seen(code)) {
                    outsidePopulation++;
                    continue;
                }
                compared++;
                if (newlyMissing.includes(code) !== projected.includes(code)) mismatches++;
            }
            mismatches += regained.length; // a projection never adds support
        }

        expect(compared).toBe(5); // C1, C8, C9, C10a in T1; X1 in T2
        expect(outsidePopulation).toBe(2); // C11 (N/A), C12 (unlinked)
        expect(mismatches).toBe(0);
        console.log(
            `[evidence-gap] correctness: ${compared} controls compared against sweep(B) + readiness(B), ` +
                `${mismatches} mismatches, ${outsidePopulation} outside the readiness population`,
        );
    });
});
