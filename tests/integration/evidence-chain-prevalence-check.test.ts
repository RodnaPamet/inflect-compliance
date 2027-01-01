/**
 * The `evidence-chain-prevalence` VM check writes the invoice evidence chain's
 * rules a second time, in SQL, so it is compared with the chain here: both statements
 * are lifted out of `deploy/vm-check/remote.sh` and run, read-only, on a
 * database where one more workspace moves the counts by exactly what
 * `getCrmInvoiceEvidenceChain` says of that workspace.
 *
 *   - PER GAP CODE: what is judged and what would be listed, over every kind of
 *     record young and old and half a day either side of its limit, with a fact
 *     taken back, a check corrected, an attempt still being sent and a quote at
 *     an account since made private.
 *     REVISION_NOT_RECONCILED reads NOT COUNTED: SQL cannot re-price a quote.
 *   - THE FIGURES: every interval and every read limit in the SQL is the code's.
 *   - PER READ: SQL finds exactly as many rows as the chain (or the evidence-gap
 *     projection) does, so it is cut, and past half, at the same limits.
 *   - BEFORE THE NOTICES TABLE IS LIVE that one gap reads NOT ASSESSED; and what
 *     ERP told CRM before it is counted, because nothing else names it.
 *   - A workspace that switched CRM off, whose organization lost it, or that was
 *     deleted counts for nothing; an empty population reads NOT ASSESSED, and a
 *     workspace that holds CRM with nothing in it reads 0.
 */
jest.mock('@/lib/crm/accounting/resolve', () => jest.requireActual('../helpers/crm-finance-workspace').fixtureAccounting());

import { readFileSync } from 'fs';
import path from 'path';
import type { Prisma, PrismaClient } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { FixtureCrash } from '@/lib/crm/accounting/fixture';
import { ageEvidenceRecord, EVIDENCE_RECORD_KINDS, makeEvidenceRecord } from '../helpers/crm-evidence-chain-records';
import { command, minutesAgo, openCrmFinanceWorkspace, type CrmFinanceWorkspace } from '../helpers/crm-finance-workspace';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { REPO_ROOT } from '../helpers/repo-files';
import { EVIDENCE_GAP_READ_CAPS, projectEvidenceGaps } from '@/app-layer/services/evidence-gap-projection';
import { getCrmInvoiceEvidenceChain } from '@/app-layer/usecases/crm/invoice-evidence-chain';
import { createCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { recordCrmInvoiceBalanceCheck, recordCrmInvoiceFact } from '@/app-layer/usecases/crm/invoice-status';
import { CRM_INVOICE_DISPATCH_GRACE_MS } from '@/lib/crm/accounting/issue-policy';
import {
    CRM_EVIDENCE_ACCEPTED_OFFER_DAYS,
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_CHAIN_STATUSES,
    CRM_EVIDENCE_GAP_CODES,
    CRM_EVIDENCE_HANDOFF_LINK_DAYS,
    CRM_EVIDENCE_ISSUE_RETRY_DAYS,
    CRM_EVIDENCE_LINK_RECORD_DAYS,
    CRM_EVIDENCE_RECONCILE_STATUSES,
    type CrmEvidenceChainReadName,
} from '@/lib/crm/invoice-evidence-chain';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const DAY = 86_400_000;
const PANEL_TENANT = 'ecprev-panel';
const fx = evidenceGapFixtures(prisma, 'ecprev');

const SCRIPT = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0])
    .find((sql) => sql.includes('ACCEPTED_NOT_OFFERED'))!;
/** The statements as psql sends them, with its variables as the script sets them when the notices table is there, or is not. */
function statements(tableIsThere: boolean): string[] {
    const [, there, missing, body] = /^\\if :has_erp_notices\n([^]*?)^\\else\n([^]*?)^\\endif\n([^]*)$/m.exec(SCRIPT)!;
    const set = Object.fromEntries([...(tableIsThere ? there : missing).matchAll(/^\\set (\w+) '(.*)'$/gm)].map((m) => [m[1], m[2]]));
    return body
        .replace(/:'(erp_\w+)'/g, (_all, name: string) => `'${set[name]}'`)
        .replace(/:(erp_\w+)/g, (_all, name: string) => set[name])
        .split(/;\s*$/m);
}
const [GAPS, READS, UNNAMED] = statements(true);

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

/** The reads statement with every limit set to `limit`: the workspaces each read is past half of it for, and past it. */
type ReadCounts = Record<string, { pastHalf: number; cut: number }>;
async function readCounts(limit: number): Promise<ReadCounts> {
    const lowered = READS.replace(/^( {2}\(\d+, '.*)$/gm, (line) => line.replace(/, \d+\)/g, `, ${limit})`));
    return Object.fromEntries((await readOnly(lowered)).map((r) => {
        expect(Number(r.rows_it_takes)).toBe(limit);
        return [r.read, { pastHalf: figure(r.past_half), cut: figure(r.cut) }];
    }));
}
/** More rows than this suite gives any one read. */
const TOP = 30;
const CHAIN_READS = Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS) as CrmEvidenceChainReadName[];
const PANEL_READS = ['evidence', 'evidenceLinks'] as const;

describeFn('the evidence-chain-prevalence VM check', () => {
    let w: CrmFinanceWorkspace;
    let gapsBefore: GapCounts;
    /** An attempt whose sender died: no answer ever came. */
    let sending: { intentId: string };
    const readsBefore: Record<number, ReadCounts> = {};

    beforeAll(async () => {
        gapsBefore = await gapCounts();
        for (let limit = 0; limit <= TOP; limit++) readsBefore[limit] = await readCounts(limit);

        w = await openCrmFinanceWorkspace(prisma, 'ecprev');
        const finance = await w.financeCtx();
        const old = new Date(Date.now() - 20 * DAY);
        for (const kind of EVIDENCE_RECORD_KINDS) {
            await makeEvidenceRecord(prisma, w, kind);
            await ageEvidenceRecord(prisma, await makeEvidenceRecord(prisma, w, kind), old);
        }
        // Half a day either side of each limit.
        for (const [kind, days] of [
            ['ACCEPTED', CRM_EVIDENCE_ACCEPTED_OFFER_DAYS], ['HANDED_OFF', CRM_EVIDENCE_HANDOFF_LINK_DAYS],
            ['LINKED', CRM_EVIDENCE_LINK_RECORD_DAYS], ['REFUSED', CRM_EVIDENCE_ISSUE_RETRY_DAYS],
        ] as const) {
            for (const age of [days - 0.5, days + 0.5]) {
                await ageEvidenceRecord(prisma, await makeEvidenceRecord(prisma, w, kind), new Date(Date.now() - age * DAY));
            }
        }
        // An accepted quote whose account its owner then made private.
        const seller = await w.sellerCtx();
        const account = await createCrmAccount(seller, { name: 'Частен Пример ООД' });
        const { deal } = await createCrmDeal(seller, { accountId: account.id, title: 'Private later', amount: '7900' });
        await ageEvidenceRecord(prisma, { revisionId: (await w.accepted(deal.id)).revisionId }, old);
        await updateCrmAccount(seller, account.id, { version: account.version, visibility: 'PRIVATE' });
        // Two attempts whose sender died: one long ago, one the first test puts inside the grace period.
        const died = async () => {
            await expect(w.issued({ afterIssue: 'CRASH' })).rejects.toBeInstanceOf(FixtureCrash);
            const { intentId, state } = await prisma.crmInvoiceAttempt.findFirstOrThrow({ where: { tenantId: w.tenantId }, orderBy: { dispatchedAt: 'desc' } });
            expect(state).toBe('DISPATCHING');
            return { intentId };
        };
        await ageEvidenceRecord(prisma, await died(), old);
        sending = await died();
        // A fact taken back and a check corrected.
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
        await fx.evidence(PANEL_TENANT, 'one', live, { expiredAt: new Date(Date.now() + 300 * DAY) });
        await fx.evidence(PANEL_TENANT, 'two', [live[0], gone], {});
        // Four that are no current evidence, each for one reason alone.
        const past = new Date(Date.now() - DAY);
        await fx.evidence(PANEL_TENANT, 'a draft', live, { status: 'DRAFT' });
        await fx.evidence(PANEL_TENANT, 'archived', live, { isArchived: true });
        await fx.evidence(PANEL_TENANT, 'deleted', live, { deletedAt: past });
        await fx.evidence(PANEL_TENANT, 'expired', live, { expiredAt: past });
    });

    afterAll(async () => {
        await fx.cleanup();
        await w.cleanup();
        await prisma.$disconnect();
    });

    it('uses the day limits and the sending grace the chain uses, and no other interval', () => {
        const interval = (sql: string, after: string) => {
            const [, rest, more] = sql.split(after);
            expect({ after, once: rest !== undefined && more === undefined }).toEqual({ after, once: true });
            return /interval '([^']+)'/.exec(rest)?.[1];
        };
        expect({
            sending: interval(GAPS, "('ATTEMPT_UNRESOLVED', "),
            handedOff: interval(GAPS, "('HANDED_OFF_NO_LINK', "),
            issuing: interval(GAPS, "('ISSUING_NO_INVOICE', "),
            linked: interval(GAPS, "('LINKED_NO_RECORD', "),
            accepted: interval(GAPS, "'ACCEPTED', 'ACCEPTED_NOT_OFFERED', "),
            linkedRead: interval(READS, "SELECT 'recordLinks' AS read"),
            acceptedRead: interval(READS, `"tenantId", 'offers' FROM`),
            all: `${GAPS}${READS}`.split("interval '").length - 1,
        }).toEqual({
            sending: `${CRM_INVOICE_DISPATCH_GRACE_MS / 1000} seconds`,
            handedOff: `${CRM_EVIDENCE_HANDOFF_LINK_DAYS} days`,
            issuing: `${CRM_EVIDENCE_ISSUE_RETRY_DAYS} days`,
            linked: `${CRM_EVIDENCE_LINK_RECORD_DAYS} days`,
            accepted: `${CRM_EVIDENCE_ACCEPTED_OFFER_DAYS} days`,
            linkedRead: `${CRM_EVIDENCE_LINK_RECORD_DAYS} days`,
            acceptedRead: `${CRM_EVIDENCE_ACCEPTED_OFFER_DAYS} days`,
            all: 7,
        });
    });

    it('counts per gap code what the chain lists, and what it judged', async () => {
        await ageEvidenceRecord(prisma, sending, new Date(Date.now() - CRM_INVOICE_DISPATCH_GRACE_MS / 2));
        const chain = await getCrmInvoiceEvidenceChain(await w.financeCtx());
        if (chain.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${chain.status}`);
        const byStatus = new Map((await prisma.crmInvoiceIntent.groupBy({
            by: ['status'], where: { tenantId: w.tenantId }, _count: { _all: true },
        })).map((r) => [r.status as string, r._count._all]));
        const entries = (statuses: readonly string[]) => statuses.reduce((n, s) => n + (byStatus.get(s) ?? 0), 0);
        // A held entry is judged only while ERP's invoice for it is unsettled.
        const heldBesideErp = await prisma.crmInvoiceIntent.count({ where: { tenantId: w.tenantId, status: 'HELD', erpNotices: { some: { settledAt: null } } } });
        expect(heldBesideErp).toBeGreaterThan(0);
        const taken = entries(CRM_EVIDENCE_CHAIN_STATUSES);
        expect(taken + heldBesideErp).toBe(chain.assessed);

        const judged: Record<string, number> = {
            ATTEMPT_UNRESOLVED: taken,
            ERP_ALSO_ISSUED: entries([...CRM_EVIDENCE_CHAIN_STATUSES, 'HELD']),
            IN_REVIEW_OPEN: taken,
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

    it('finds the rows the chain and the panel find, so a read is cut and past half at the same limits', async () => {
        const rows = await readOnly(READS);
        const limits = (answer: string) => Object.fromEntries(rows.filter((r) => r.answer === answer).map((r) => [r.read, Number(r.rows_it_takes)]));
        expect(limits('evidence chain')).toEqual(CRM_EVIDENCE_CHAIN_READ_CAPS);
        const { evidence, evidenceLinks } = EVIDENCE_GAP_READ_CAPS;
        expect(limits('evidence-gap panel')).toEqual({ evidence, evidenceLinks });

        const finance = await w.financeCtx();
        const chainIsCut = async (read: CrmEvidenceChainReadName, limit: number) => {
            const v = await getCrmInvoiceEvidenceChain(finance, { caps: { [read]: limit } });
            return v.status === 'INCOMPLETE' ? v.cutReads.includes(read)
                : v.status === 'PARTIAL' && (read === 'reconcile' ? v.reconcileCut : v.offersCut) !== null;
        };
        const panelIsCut = async (read: (typeof PANEL_READS)[number], limit: number) => {
            const p = await projectEvidenceGaps(fx.ctx(PANEL_TENANT), { horizonDays: 30, caps: { [read]: limit } });
            return p.status === 'INCOMPLETE' && p.truncatedReads.includes(read);
        };
        // The rows a read finds: the first limit at which the code itself is not cut.
        const found: Record<string, number> = {};
        const count = async (read: string, isCut: (limit: number) => Promise<boolean>) => {
            let limit = 1;
            while (limit < TOP && (await isCut(limit))) limit++;
            found[read] = limit;
        };
        for (const read of CHAIN_READS) await count(read, (limit) => chainIsCut(read, limit));
        for (const read of PANEL_READS) await count(read, (limit) => panelIsCut(read, limit));
        // Every read was cut at least once, and none ran past the limits compared below.
        expect(Object.entries(found).filter(([, n]) => n < 2 || n >= TOP)).toEqual([]);

        for (let limit = 0; limit <= TOP; limit++) {
            const now = await readCounts(limit);
            const added = Object.fromEntries(Object.entries(now).map(([read, n]) => [
                read, { pastHalf: n.pastHalf - readsBefore[limit][read].pastHalf, cut: n.cut - readsBefore[limit][read].cut },
            ]));
            const wanted = Object.fromEntries(Object.entries(found).map(([read, n]) => [
                read, { pastHalf: Math.floor(limit / 2) < n ? 1 : 0, cut: limit < n ? 1 : 0 },
            ]));
            expect({ limit, added }).toEqual({ limit, added: wanted });
        }
    });

    it('before the notices table is live, that gap reads NOT ASSESSED and every other line is the same', async () => {
        const [gaps, reads, unnamed] = statements(false);
        expect(`${gaps}${reads}${unnamed}`).not.toContain('CrmInvoiceErpNotice');
        const now = await readOnly(GAPS);
        expect(await readOnly(gaps)).toEqual(now.map((r) => (r.gap === 'ERP_ALSO_ISSUED'
            ? { gap: r.gap, workspaces_judged: BigInt(0), judged: BigInt(0), workspaces_with_it: 'NOT ASSESSED', would_be_listed: 'NOT ASSESSED' } : r)));
        const withoutErp = (rows: Row[]) => rows.filter((r) => r.read !== 'erpInvoices');
        expect(withoutErp(await readOnly(reads))).toEqual(withoutErp(await readOnly(READS)));
        expect(Object.values((await readOnly(unnamed))[0]).every((n) => Number(n) > 0)).toBe(true);
    });

    it('counts ERP’s invoices that only the audit log has, and entries held for its figures with no notice', async () => {
        const counted = async () => Object.values((await readOnly(UNNAMED))[0]).map(Number);
        const before = await counted();
        const notices = await prisma.crmInvoiceErpNotice.findMany({ where: { tenantId: w.tenantId }, select: { id: true, intentStatus: true } });
        const held = notices.filter((n) => n.intentStatus === 'HELD').length;
        expect([held > 0, held < notices.length]).toEqual([true, true]);
        const undo = new Error('undo');
        await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
            // As the build before the table left them.
            await tx.crmInvoiceErpNotice.deleteMany({ where: { tenantId: w.tenantId } });
            const after = Object.values((await tx.$queryRawUnsafe<Row[]>(UNNAMED))[0]).map(Number);
            expect(after.map((n, i) => n - before[i])).toEqual([notices.length - held, held, 1]);
            throw undo;
        }).catch((err: unknown) => {
            if (err !== undo) throw err;
        });
    });

    it('leaves out a workspace that switched CRM off, whose organization lost it, or that was deleted', async () => {
        const none = Object.fromEntries(CRM_EVIDENCE_GAP_CODES.map((gap) => [gap, [0, 0, 0, 0]]));
        const chainReads = async () => {
            const now = await readCounts(0);
            return CHAIN_READS.map((read) => now[read].cut - readsBefore[0][read].cut);
        };
        const nothing = Array(11).fill(0);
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

    it('an empty population reads NOT ASSESSED, and a workspace with nothing in it reads 0', async () => {
        const undo = new Error('undo');
        const seen: Record<'none' | 'bare', { gaps: Row[]; reads: Row[] }> = { none: { gaps: [], reads: [] }, bare: { gaps: [], reads: [] } };
        await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
            const look = async () => ({ gaps: await tx.$queryRawUnsafe<Row[]>(GAPS), reads: await tx.$queryRawUnsafe<Row[]>(READS) });
            await tx.$executeRawUnsafe('UPDATE "Tenant" SET "deletedAt" = now() WHERE "deletedAt" IS NULL');
            seen.none = await look();
            // The panel's workspace alone, now in an organization that holds CRM: evidence, and no finance entry.
            await tx.$executeRawUnsafe('UPDATE "Tenant" SET "deletedAt" = NULL, "organizationId" = $1 WHERE id = $2', w.organizationId, PANEL_TENANT);
            seen.bare = await look();
            throw undo;
        }).catch((err: unknown) => {
            if (err !== undo) throw err;
        });
        const nothingJudged = Array(8).fill([0, 'NOT ASSESSED', 'NOT ASSESSED']);
        for (const { gaps } of [seen.none, seen.bare]) {
            expect(gaps.map((r) => [figure(r.judged), r.workspaces_with_it, r.would_be_listed])).toEqual(nothingJudged);
        }
        const reads = ({ reads: rows }: { reads: Row[] }) =>
            rows.map((r) => [figure(r.workspaces_looked_at), figure(r.workspaces_with_rows), r.past_half, r.cut]);
        expect(reads(seen.none)).toEqual(Array(13).fill([0, 0, 'NOT ASSESSED', 'NOT ASSESSED']));
        expect(reads(seen.bare)).toEqual([...Array(11).fill([1, 0, '0', '0']), ...Array(2).fill([1, 1, '0', '0'])]);
    });
});
