/**
 * The regression P18.2 must hold (Inflect Business): a year is frozen while a
 * stock cost and a payroll correction are still to come, draft statements are
 * made from it, and only then do the two arrive. The month must not lock on
 * the old figures, the draft statements must not survive them, and what was
 * frozen first must stay readable beside what replaced it.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { statementsFixture } from '../helpers/erp-statements-fixture';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { decideErpCloseImport, importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { freezeErpCloseRun, getErpCloseSnapshot, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { getErpStatements, prepareErpStatements } from '@/app-layer/usecases/erp/statements/sets';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpclsta', { explicitT1: true });
const cw = closeWorld(prisma, w);
const statements = statementsFixture(prisma, w);
const MONTH = '2026-12';

let c: CloseCompany;
let runId = '';

const run = () => getErpCloseRun(c.owner, c.bookId, runId);
const holdsOf = async () => (await run()).items.filter((i) => (i.reading as { blockers: unknown[] } | null)?.blockers.length).map((i) => i.itemCode).sort();
const prepare = (basis: 'PROVISIONAL' | 'FINAL') => prepareErpStatements(c.owner, c.bookId, { commandId: closeCommand(), fiscalYear: 2026, basis });

/** A subledger's own balance, brought in by one person and approved by another. */
async function deliver(sourceCode: 'INVENTORY' | 'PAYROLL', accountCode: string, balance: string, pending: Array<{ pendingCode: 'STOCK_COST' | 'PAYROLL_CORRECTION'; reference: string }>) {
    const row = await importErpCloseBalances(c.owner, {
        bookId: c.bookId, periodCode: MONTH, sourceCode, asOfDay: '2026-12-31', balances: [{ accountCode, balance }], pending, evidenceReference: `${sourceCode}-DEC`, commandId: closeCommand(),
    });
    return decideErpCloseImport(c.controller, c.bookId, row.id, { decision: 'APPROVE', expectedVersion: 1 });
}
const lockRefusal = async () => lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: (await run()).version }).then(() => null, (e) => e);
const heldItems = (e: { details: { holds: Array<{ itemCode: string }> } }) => e.details.holds.map((h) => h.itemCode);

beforeAll(async () => {
    await w.setUp();
    c = await cw.company([MONTH]);
    await c.post('2026-12-05', [closeLine('501', 'DEBIT', '1000.00'), closeLine('702', 'CREDIT', '1000.00')]);
    await c.post('2026-12-06', [closeLine('302', 'DEBIT', '300.00'), closeLine('501', 'CREDIT', '300.00')], 'INVENTORY');
    await c.post('2026-12-28', [closeLine('601', 'DEBIT', '200.00'), closeLine('421', 'CREDIT', '200.00')], 'PAYROLL');
    await statements.profile(c);
    runId = (await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: MONTH, commandId: closeCommand() })).id;
});
afterAll(async () => {
    await cw.tearDown();
    await prisma.$disconnect();
});

it('does not let a year lock on figures that a late stock cost and payroll correction changed', async () => {
    // Both subledgers agree with the ledger and say what is still missing.
    await deliver('INVENTORY', '302', '300.00', [{ pendingCode: 'STOCK_COST', reference: 'COGS-12' }]);
    await deliver('PAYROLL', '421', '-200.00', [{ pendingCode: 'PAYROLL_CORRECTION', reference: 'PAY-12-A' }]);
    await c.signAll(runId);
    expect(await holdsOf()).toEqual(['CLOSING_TRANSFER', 'INVENTORY', 'PAYROLL']);

    // A provisional freeze is allowed, and names what it lacks.
    await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: 1 });
    const first = await getErpCloseSnapshot(c.owner, c.bookId, runId, 1);
    expect(first.frozen.resultBeforeTaxMinor).toBe('80000');
    const draft = await prepare('PROVISIONAL');
    expect(draft.setStatus).toBe('DRAFT');

    // While either is pending, nobody can lock.
    const early = await lockRefusal();
    expect(early.details.reason).toBe('ERP_CLOSE_NOT_CURRENT');
    expect(heldItems(early)).toEqual(expect.arrayContaining(['INVENTORY', 'PAYROLL']));
    expect((await getErpStatements(c.owner, c.bookId, draft.id)).setStatus).toBe('DRAFT');

    // They arrive, and move the ledger under the freeze and the draft statements.
    await c.post('2026-12-31', [closeLine('602', 'DEBIT', '120.00'), closeLine('302', 'CREDIT', '120.00')], 'INVENTORY');
    await c.post('2026-12-31', [closeLine('601', 'DEBIT', '30.00'), closeLine('421', 'CREDIT', '30.00')], 'PAYROLL');
    const late = await lockRefusal();
    expect(late.details).toMatchObject({ reason: 'ERP_CLOSE_NOT_CURRENT', frozenMoved: true });
    expect(late.details.staleItems).toContain('TRIAL_BALANCE');
    expect(await getErpStatements(c.owner, c.bookId, draft.id)).toMatchObject({ setStatus: 'INVALIDATED', closedCode: 'SOURCE_CHANGED' });
    expect((await c.period(MONTH)).status).toBe('OPEN');

    // One source made current is not enough.
    await deliver('INVENTORY', '302', '180.00', []);
    expect(heldItems(await lockRefusal())).toContain('PAYROLL');
    await deliver('PAYROLL', '421', '-230.00', []);
    expect(await holdsOf()).toEqual(['CLOSING_TRANSFER']);

    const transfer = await proposeErpCloseAdjustment(c.owner, c.bookId, runId, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123', evidenceReference: 'CLOSE-2026', commandId: closeCommand() });
    await decideErpCloseAdjustment(c.controller, c.bookId, transfer.id, { decision: 'APPROVE', expectedVersion: 1 });
    // Every source agrees again, but nobody has signed what it says now.
    expect((await lockRefusal()).details.reason).toBe('ERP_CLOSE_NOT_CURRENT');

    await c.signAll(runId);
    const frozen = await freezeErpCloseRun(c.owner, c.bookId, runId, { expectedVersion: (await run()).version });
    expect(frozen.snapshotNo).toBe(2);
    const second = await getErpCloseSnapshot(c.owner, c.bookId, runId, 2);
    expect(second.frozen.resultBeforeTaxMinor).toBe('65000');
    expect(second.differences).toEqual(expect.arrayContaining([
        { kind: 'ACCOUNT', accountCode: '302', currency: 'EUR', fromMinor: '30000', toMinor: '18000' },
        { kind: 'ACCOUNT', accountCode: '421', currency: 'EUR', fromMinor: '-20000', toMinor: '-23000' },
    ]));
    // The first freeze stays as it was, beside what replaced it.
    expect(await getErpCloseSnapshot(c.owner, c.bookId, runId, 1)).toEqual(first);

    await lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: frozen.version });
    expect((await c.period(MONTH)).status).toBe('CLOSED');

    // The statements are made again, from the locked figures.
    const final = await prepare('FINAL');
    expect(final).toMatchObject({ setStatus: 'DRAFT', statementBasis: 'FINAL' });
    expect(final.revision).toBeGreaterThan(draft.revision);
    expect(final.contentHash).not.toBe(draft.contentHash);
});
