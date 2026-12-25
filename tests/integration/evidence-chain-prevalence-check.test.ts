/**
 * The `evidence-chain-prevalence` VM check writes the invoice evidence chain's
 * rules a second time, in SQL, so it is held to the chain here: both statements
 * are lifted out of `deploy/vm-check/remote.sh` and run, read-only, on a
 * database where one more workspace moves the counts by exactly what
 * `getCrmInvoiceEvidenceChain` says of that workspace.
 *
 *   - PER GAP CODE: what is judged and what would be listed, over every kind of
 *     record young and old, with a fact taken back and a check corrected.
 *     REVISION_NOT_RECONCILED reads NOT COUNTED: SQL cannot re-price a quote.
 *   - PER READ: a read is cut in SQL at the limit at which the chain (or the
 *     evidence-gap projection) says it was cut, and the limits are the code's.
 *   - A workspace that switched CRM off, whose organization lost it, or that was
 *     deleted counts for nothing; an empty population reads NOT ASSESSED.
 */
jest.mock('@/lib/crm/accounting/resolve', () => jest.requireActual('../helpers/crm-finance-workspace').fixtureAccounting());

import { readFileSync } from 'fs';
import path from 'path';
import type { Prisma, PrismaClient } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { ageEvidenceRecord, EVIDENCE_RECORD_KINDS, makeEvidenceRecord } from '../helpers/crm-evidence-chain-records';
import { command, minutesAgo, openCrmFinanceWorkspace, type CrmFinanceWorkspace } from '../helpers/crm-finance-workspace';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { REPO_ROOT } from '../helpers/repo-files';
import { EVIDENCE_GAP_READ_CAPS, projectEvidenceGaps } from '@/app-layer/services/evidence-gap-projection';
import { getCrmInvoiceEvidenceChain } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import { recordCrmInvoiceBalanceCheck, recordCrmInvoiceFact } from '@/app-layer/usecases/crm/invoice-status';
import {
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_CHAIN_STATUSES,
    CRM_EVIDENCE_GAP_CODES,
    CRM_EVIDENCE_RECONCILE_STATUSES,
    type CrmEvidenceChainReadName,
} from '@/lib/crm/invoice-evidence-chain';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const DAY = 86_400_000;
const PANEL_TENANT = 'ecprev-panel';
const fx = evidenceGapFixtures(prisma, 'ecprev');

const [GAPS, READS] = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0])
    .find((sql) => sql.includes('ACCEPTED_NOT_OFFERED'))!
    .split(/;\s*$/m);

type Row = Record<string, string | number | bigint>;
const readOnly = (sql: string): Promise<Row[]> =>
    prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return tx.$queryRawUnsafe<Row[]>(sql);
    });
/** A printed count; NOT ASSESSED and NOT COUNTED hold no figure. */
const figure = (v: Row[string]) => (typeof v === 'string' && v.startsWith('NOT ') ? 0 : Number(v));

type GapCounts = Record<string, [workspacesJudged: number, judged: number, workspacesWithIt: number, listed: number]>;
async function gapCounts(): Promise<GapCounts> {
    const rows = await readOnly(GAPS);
    expect(rows.map((r) => r.gap)).toEqual([...CRM_EVIDENCE_GAP_CODES]);
    return Object.fromEntries(rows.map((r) => [
        r.gap, [figure(r.workspaces_judged), figure(r.judged), figure(r.workspaces_with_it), figure(r.would_be_listed)],
    ]));
}
const moved = (after: GapCounts, before: GapCounts): GapCounts =>
    Object.fromEntries(Object.entries(after).map(([gap, counts]) => [gap, counts.map((n, i) => n - before[gap][i])])) as GapCounts;

/** The reads statement with every limit lowered to `limit`: how many workspaces each read is cut for. */
async function cutsAt(limit: number): Promise<Record<string, number>> {
    const lowered = READS.replace(/^( {2}\(\d+, '.*)$/gm, (line) => line.replace(/, \d+\)/g, `, ${limit})`));
    return Object.fromEntries((await readOnly(lowered)).map((r) => {
        expect(Number(r.rows_it_takes)).toBe(limit);
        return [r.read, figure(r.cut)];
    }));
}
const LIMITS = [1, 2, 3, 5];

describeFn('the evidence-chain-prevalence VM check', () => {
    let w: CrmFinanceWorkspace;
    let gapsBefore: GapCounts;
    const cutsBefore: Record<number, Record<string, number>> = {};

    beforeAll(async () => {
        gapsBefore = await gapCounts();
        for (const limit of [0, ...LIMITS]) cutsBefore[limit] = await cutsAt(limit);

        w = await openCrmFinanceWorkspace(prisma, 'ecprev');
        const finance = await w.financeCtx();
        const old = new Date(Date.now() - 20 * DAY);
        for (const kind of EVIDENCE_RECORD_KINDS) {
            await makeEvidenceRecord(prisma, w, kind);
            await ageEvidenceRecord(prisma, await makeEvidenceRecord(prisma, w, kind), old);
        }
        // Old enough for the 7 days and not for the 14, then a fact taken back and a check corrected.
        const between = new Date(Date.now() - 10 * DAY);
        for (const kind of ['ACCEPTED', 'HANDED_OFF', 'LINKED', 'REFUSED'] as const) {
            await ageEvidenceRecord(prisma, await makeEvidenceRecord(prisma, w, kind), between);
        }
        const takenBack = await w.linked();
        const mistaken = await recordCrmInvoiceFact(finance, takenBack.id, { kind: 'DELIVERED', code: 'EMAIL', occurredAt: minutesAgo(1), commandId: command() });
        await recordCrmInvoiceFact(finance, takenBack.id, { kind: 'RETRACTED', code: 'ENTERED_IN_ERROR', retractsFactId: mistaken.fact.id, commandId: command() });
        const corrected = await w.linked();
        const wrong = await recordCrmInvoiceBalanceCheck(finance, corrected.id, { unpaid: '3900', sourceTimestamp: minutesAgo(2), commandId: command() });
        await recordCrmInvoiceBalanceCheck(finance, corrected.id, {
            unpaid: '2900', sourceTimestamp: minutesAgo(1), correctsObservationId: wrong.observation!.id, correctionCode: 'WRONG_AMOUNT', commandId: command(),
        });
        const withdrawn = await w.linked();
        const misread = await recordCrmInvoiceBalanceCheck(finance, withdrawn.id, { unpaid: '3900', sourceTimestamp: minutesAgo(1), commandId: command() });
        await recordCrmInvoiceBalanceCheck(finance, withdrawn.id, {
            correctsObservationId: misread.observation!.id, correctionCode: 'ENTERED_IN_ERROR', note: 'Read from another ledger.', commandId: command(),
        });
        for (const { id: intentId } of [takenBack, corrected, withdrawn]) await ageEvidenceRecord(prisma, { intentId }, old);

        await fx.tenant(PANEL_TENANT, { panel: true });
        const live = [await fx.control(PANEL_TENANT, 'A', []), await fx.control(PANEL_TENANT, 'B', [])];
        const gone = await fx.control(PANEL_TENANT, 'GONE', []);
        await prisma.control.update({ where: { id: gone }, data: { deletedAt: new Date() } });
        await fx.evidence(PANEL_TENANT, 'one', live, {});
        await fx.evidence(PANEL_TENANT, 'two', [live[0], gone], {});
        await fx.evidence(PANEL_TENANT, 'a draft', live, { status: 'DRAFT' });
    });

    afterAll(async () => {
        await fx.cleanup();
        await w.cleanup();
        await prisma.$disconnect();
    });

    it('counts per gap code what the chain lists, and what it judged', async () => {
        const chain = await getCrmInvoiceEvidenceChain(await w.financeCtx());
        if (chain.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${chain.status}`);
        const byStatus = new Map((await prisma.crmInvoiceIntent.groupBy({
            by: ['status'], where: { tenantId: w.tenantId }, _count: { _all: true },
        })).map((r) => [r.status as string, r._count._all]));
        const entries = (statuses: readonly string[]) => statuses.reduce((n, s) => n + (byStatus.get(s) ?? 0), 0);
        expect(entries(CRM_EVIDENCE_CHAIN_STATUSES)).toBe(chain.assessed);

        const judged: Record<string, number> = {
            ATTEMPT_UNRESOLVED: chain.assessed,
            IN_REVIEW_OPEN: chain.assessed,
            HANDED_OFF_NO_LINK: entries(['HANDED_OFF']),
            ISSUING_NO_INVOICE: entries(['ISSUING']),
            ACCEPTED_NOT_OFFERED: chain.openOffers,
            LINKED_NO_RECORD: entries(['LINKED']),
            REVISION_NOT_RECONCILED: entries(CRM_EVIDENCE_RECONCILE_STATUSES),
        };
        const expected = Object.fromEntries(CRM_EVIDENCE_GAP_CODES.map((gap) => {
            // Every code is drawn, and every code leaves some of what it judged unlisted.
            expect({ gap, some: chain.counts[gap] > 0, all: chain.counts[gap] >= judged[gap] }).toEqual({ gap, some: true, all: false });
            return [gap, gap === 'REVISION_NOT_RECONCILED' ? [1, judged[gap], 0, 0] : [1, judged[gap], 1, chain.counts[gap]]];
        }));
        expect(moved(await gapCounts(), gapsBefore)).toEqual(expected);
        const reconciled = (await readOnly(GAPS)).find((r) => r.gap === 'REVISION_NOT_RECONCILED')!;
        expect([reconciled.workspaces_with_it, reconciled.would_be_listed]).toEqual(['NOT COUNTED', 'NOT COUNTED']);
    });

    it('says a read is cut exactly where the chain and the panel say so, at the limits they use', async () => {
        const rows = await readOnly(READS);
        const limits = (answer: string) => Object.fromEntries(rows.filter((r) => r.answer === answer).map((r) => [r.read, Number(r.rows_it_takes)]));
        expect(limits('evidence chain')).toEqual(CRM_EVIDENCE_CHAIN_READ_CAPS);
        const { evidence, evidenceLinks } = EVIDENCE_GAP_READ_CAPS;
        expect(limits('evidence-gap panel')).toEqual({ evidence, evidenceLinks });

        const finance = await w.financeCtx();
        const cutOnce = new Set<string>();
        for (const limit of LIMITS) {
            const wanted: Record<string, number> = {};
            for (const read of Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS) as CrmEvidenceChainReadName[]) {
                const v = await getCrmInvoiceEvidenceChain(finance, { caps: { [read]: limit } });
                const cut = v.status === 'INCOMPLETE' ? v.cutReads.includes(read)
                    : v.status === 'PARTIAL' && (read === 'reconcile' ? v.reconcileCut : v.offersCut) !== null;
                wanted[read] = cut ? 1 : 0;
            }
            for (const read of ['evidence', 'evidenceLinks'] as const) {
                const p = await projectEvidenceGaps(fx.ctx(PANEL_TENANT), { horizonDays: 30, caps: { [read]: limit } });
                wanted[read] = p.status === 'INCOMPLETE' && p.truncatedReads.includes(read) ? 1 : 0;
            }
            const now = await cutsAt(limit);
            expect({ limit, cuts: Object.fromEntries(Object.keys(now).map((k) => [k, now[k] - cutsBefore[limit][k]])) }).toEqual({ limit, cuts: wanted });
            for (const [read, cut] of Object.entries(wanted)) if (cut) cutOnce.add(read);
        }
        expect(cutOnce.size).toBe(12);
    });

    it('leaves out a workspace that switched CRM off, whose organization lost it, or that was deleted', async () => {
        const none = Object.fromEntries(CRM_EVIDENCE_GAP_CODES.map((gap) => [gap, [0, 0, 0, 0]]));
        const chainReads = async () => {
            const now = await cutsAt(0);
            return Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS).map((read) => now[read] - cutsBefore[0][read]);
        };
        const nothing = Array(10).fill(0);
        const { tenantId } = w;
        await prisma.tenantModuleOptOut.create({ data: { tenantId, module: 'CRM' } });
        expect([moved(await gapCounts(), gapsBefore), await chainReads()]).toEqual([none, nothing]);
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId } });

        const grant = { where: { organizationId_module: { organizationId: w.organizationId, module: 'CRM' as const } } };
        await prisma.organizationModuleGrant.update({ ...grant, data: { revokedAt: new Date() } });
        expect([moved(await gapCounts(), gapsBefore), await chainReads()]).toEqual([none, nothing]);
        await prisma.organizationModuleGrant.update({ ...grant, data: { revokedAt: null } });

        await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        expect([moved(await gapCounts(), gapsBefore), await chainReads()]).toEqual([none, nothing]);
        await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: null } });
        expect((await chainReads()).every((n) => n === 1)).toBe(true);
    });

    it('an empty population reads NOT ASSESSED, never zero', async () => {
        const undo = new Error('undo');
        let gaps: Row[] = [];
        let reads: Row[] = [];
        await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
            await tx.$executeRawUnsafe('UPDATE "Tenant" SET "deletedAt" = now() WHERE "deletedAt" IS NULL');
            gaps = await tx.$queryRawUnsafe<Row[]>(GAPS);
            reads = await tx.$queryRawUnsafe<Row[]>(READS);
            throw undo;
        }).catch((err: unknown) => {
            if (err !== undo) throw err;
        });
        expect(gaps.map((r) => [figure(r.judged), r.workspaces_with_it, r.would_be_listed])).toEqual(Array(7).fill([0, 'NOT ASSESSED', 'NOT ASSESSED']));
        expect(reads.map((r) => [figure(r.workspaces_with_rows), r.past_half, r.cut])).toEqual(Array(12).fill([0, 'NOT ASSESSED', 'NOT ASSESSED']));
    });
});
