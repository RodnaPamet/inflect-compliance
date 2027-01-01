/**
 * P27.H — THE REVIEW OF ONE SHADOW MONTH, FROM ITS CLOSE TO A RESTORE (Inflect
 * Business), against the real database with synthetic people: one month closed
 * in ERP beside the former system, its payroll compared twice, one correction
 * compared, and the workspace put back from a copy taken before the correction.
 *
 * In a file of its own because it needs payroll's world of people and months.
 * What each comparison finds and refuses is `erp-cutover-parallel*`'s to prove;
 * here is that the parts hold together, and that a restore changes no answer.
 *
 * The restore is a copy of every row of the workspace, put back the way a
 * database restore would. A real one, of the whole database to its own
 * instance, is the operator's drill (`docs/runbooks/erp-cutover.md`), not a test's.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { FORMER, HAND, JULY, PAY_ACK, money, openParallelMonth, type Figures, type ParallelMonth } from '../helpers/erp-cutover-parallel-month';
import { eraseWorkspaceRows, RESTORE_SIGN_OFF, workspaceBackup, workspaceContent } from '../helpers/erp-cutover-path';
import { reasonOf } from '../helpers/erp-payroll-fixtures';
import { assertErpEffectsOpenInTx } from '@/app-layer/usecases/erp/cutover/authority';
import { getErpParallelCertificate, signOffErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { getErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';
import { releaseErpRestoreHold, runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';
import { placeErpRestoreHold } from '@/app-layer/usecases/erp/restore-hold';
import { ERP_AREAS } from '@/lib/erp/cutover/areas';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(400_000);

let m: ParallelMonth;
let backup: Awaited<ReturnType<typeof workspaceBackup>> | null = null;
let content: Record<string, string>;
let closeId = '';
let julyRun = '';

/** What an act of this kind is answered with, over every area. */
const answers = async (act: 'ISSUE' | 'SEND') => new Set(await Promise.all(ERP_AREAS.map((domain) =>
    reasonOf(runInTenantContext(m.shop.preparer, (db) => assertErpEffectsOpenInTx(db, m.shop.preparer, { bookId: m.bookId, domain, act }))))));

/** A rehearsal keeps its own books, marked as one, and lets nothing leave. */
async function expectRehearsal() {
    expect(await answers('SEND')).toEqual(new Set(['ERP_REHEARSAL_WORKSPACE']));
    expect(await answers('ISSUE')).toEqual(new Set(['accepted']));
}

/** The correction, from the late absence to its comparison: its run, and what it owes. */
async function correct(): Promise<{ id: string; figures: Figures }> {
    await m.lateAbsence();
    const { id } = await m.shop.decide(await m.prepareCorrection(), PAY_ACK);
    const figures = await m.owed(id);
    expect(await m.check(m.shop.preparer, 'PAYROLL_CORRECTION', figures, id)).toMatchObject({ checkResult: 'MATCHES', linesCompared: 8, variances: [] });
    return { id, figures };
}
async function sign() {
    const { kinds, write } = await m.quietAreas();
    for (const kind of kinds) await write(kind, 1);
    const { run } = await getErpParallelRun(m.shop.preparer, m.runId);
    return signOffErpParallelRun(m.shop.approver, m.runId, { expectedVersion: run.version });
}
const payRuns = () => prisma.erpPayRun.count({ where: { tenantId: m.tenantId } });

beforeAll(async () => {
    m = await openParallelMonth(prisma, 'cutover-close');
});
afterAll(async () => {
    await backup?.drop();
    await eraseWorkspaceRows(prisma, [m.tenantId]);
    await m.tearDown();
    await prisma.$disconnect();
});

it('one month is compared twice by two people and closed, and nothing of it leaves', async () => {
    julyRun = (await m.shop.decide(await m.shop.prepare(JULY), PAY_ACK)).id;
    expect(await m.check(m.shop.preparer, 'PAYROLL', FORMER)).toMatchObject({ checkResult: 'MATCHES', linesCompared: 8 });
    expect(await m.check(m.second, 'PAYROLL_SECOND', FORMER)).toMatchObject({ checkResult: 'MATCHES', linesCompared: 8 });
    await postErpPayRun(m.shop.preparer, julyRun);
    closeId = await m.closeMonth();
    expect((await getErpParallelRun(m.shop.preparer, m.runId)).gaps).toMatchObject({ secondNotSeparate: false, unexplained: [] });
    expect(await prisma.erpCloseRun.findUniqueOrThrow({ where: { id: closeId }, select: { closeStatus: true } })).toEqual({ closeStatus: 'LOCKED' });
    await expectRehearsal();
});

it('put back from before its correction, the closed month reads the same, and the correction made again owes the same', async () => {
    backup = await workspaceBackup(prisma, m.tenantId);
    content = await workspaceContent(prisma, m.tenantId);
    const runs = await payRuns();

    const first = await correct();
    expect(Number(first.figures.NET_PAY)).toBeLessThan(0);
    const signed = await sign();
    expect(await payRuns()).toBe(runs + 1);
    expect(await workspaceContent(prisma, m.tenantId)).not.toEqual(content);

    await backup.restore();
    expect(await workspaceContent(prisma, m.tenantId)).toEqual(content);
    expect(await payRuns()).toBe(runs);
    expect(await reasonOf(getErpParallelCertificate(m.shop.preparer, m.runId))).toBe('ERP_PARALLEL_NOT_SIGNED_OFF');

    await placeErpRestoreHold({ tenantSlug: m.tenantId, restoredFromAt: backup.at, manifest: { contract: 'erp-restore-manifest/1', books: [{ bookId: m.bookId, highestNumber: 0 }], effects: [] } });
    for (const act of ['ISSUE', 'SEND'] as const) expect(await answers(act)).toEqual(new Set(['MODULE_DISPATCH_HELD']));
    const checked = await runErpRestoreChecks(m.shop.preparer);
    // The preparer reads no payments, so that check is not among them, and all six still passed.
    expect(checked.hold).toMatchObject({ checksPassed: true, withheld: { checksFailed: 0 } });
    expect((checked.hold?.lastChecks ?? []).map((c) => [c.kind, c.passed])).toEqual(['DOCUMENTS', 'FILINGS', 'PAYROLL', 'STOCK', 'OBJECTS'].map((c) => [c, true]));
    expect((await releaseErpRestoreHold(m.shop.preparer, { expectedVersion: checked.hold?.version as number, ...RESTORE_SIGN_OFF })).held).toBe(false);
    await expectRehearsal();

    // What was compared before the backup is still what ERP says, by hand and by hash.
    expect(await m.owed(julyRun)).toEqual(FORMER);
    expect(await verifyErpPayRun(m.shop.preparer, julyRun)).toMatchObject({ outcome: 'REPRODUCED' });
    expect(await m.check(m.shop.preparer, 'PAYROLL', FORMER)).toMatchObject({ checkResult: 'MATCHES', replayed: true });
    expect(await m.check(m.second, 'PAYROLL_SECOND', FORMER)).toMatchObject({ checkResult: 'MATCHES', replayed: true });

    // The correction the restore lost never left ERP, so it is made again: once, and for the same amounts.
    const again = await correct();
    expect(again.figures).toEqual(first.figures);
    expect(await payRuns()).toBe(runs + 1);
    const all = (await m.owed(julyRun)).NET_PAY;
    expect(Number(all) + Number(again.figures.NET_PAY)).toBeLessThan(3 * HAND.NET_PAY / 100);
    expect(all).toBe(money(3 * HAND.NET_PAY));

    const resigned = await sign();
    const said = (c: typeof signed) => ({ ...c.certificate, signedAt: null, checks: c.certificate.checks.map(({ contentHash: _hash, ...rest }) => rest) });
    expect(said(resigned)).toEqual(said(signed));
    expect(resigned.certificate.closeFrozenHash).toBe(signed.certificate.closeFrozenHash);
    expect(await getErpParallelCertificate(m.shop.preparer, m.runId)).toEqual({ certificate: resigned.certificate, certificateHash: resigned.certificateHash, seal: resigned.seal });
});
