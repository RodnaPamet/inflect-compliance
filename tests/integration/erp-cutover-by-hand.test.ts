/**
 * P28 — THE SHORTER SET-UP FOR FILING BY HAND (Inflect Business), against the
 * real database. It leaves lines out of the checklist and nothing else: the
 * freeze, the signatures, the owner's start and every later refusal are the
 * full move's own, and what it does not cover is refused by the database too.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { CUTOVER_NOW, cutoverCommand, cutoverPath, type CutoverPath } from '../helpers/erp-cutover-path';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import { runInTenantContext } from '@/lib/db-context';
import { assertErpEffectsOpenInTx } from '@/app-layer/usecases/erp/cutover/authority';
import { activateErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { refreshErpCutoverChecklist } from '@/app-layer/usecases/erp/cutover/checklist';

const prisma: PrismaClient = prismaTestClient();
let p: CutoverPath;
const BY_HAND = { setupKind: 'BY_HAND', formerSystemLabel: null, areas: ['FILINGS'] } as const;
const before = new Date('2026-05-20T10:00:00.000Z');

/** A day in the middle of a month: filings alone may start on any day. */
const DAY = '2026-06-10';

async function drills(bookId: string, kinds: readonly string[]): Promise<void> {
    await rawRows(prisma, kinds.map((drillKind) => ['ErpCutoverDrill', {
        tenantId: p.w.T1, bookId, drillKind, drillOutcome: 'PASSED', startedAt: before, finishedAt: before, recordedByUserId: p.w.user.clerk, reviewedByUserId: p.w.user.controller,
        reviewedAt: before, reviewOutcome: 'CONFIRMED', evidenceReference: `DRILL-${drillKind}`,
    }] as const));
}
const mayFile = (bookId: string) => runInTenantContext(p.owner, (db) => assertErpEffectsOpenInTx(db, p.owner, { bookId, domain: 'FILINGS', act: 'SEND' }));

beforeAll(async () => { p = await cutoverPath(prisma, 'erpcuthand'); });
afterAll(async () => {
    await p.tearDown();
    await prisma.$disconnect();
});

it('opens tax filings on two drills and three signatures, with no former records or trial month', async () => {
    const bookId = await p.book();
    await drills(bookId, ['CORRECTION', 'REJECTED_FILE']);
    const { cutover } = await p.plan(bookId, { ...BY_HAND, cutoverDay: DAY });
    expect(cutover).toMatchObject({ setupKind: 'BY_HAND', withCrm: false, formerSystemLabel: null });
    const planned = await p.view(cutover.id);
    expect(planned.capacities).toEqual(['OWNER', 'CONTROLLER', 'ACCOUNTANT']);
    expect(planned.items.map((i) => i.itemCode)).not.toEqual(expect.arrayContaining(['PARALLEL_CERTIFIED']));
    expect(planned.items.filter((i) => i.itemCode === 'DRILL').map((i) => i.itemStatus)).toEqual(['DONE', 'DONE']);
    expect(await reasonOf(mayFile(bookId))).toBe('ERP_AUTHORITY_EXTERNAL');

    await p.answerAll(cutover.id);
    await p.drain();
    await refreshErpCutoverChecklist(p.clerk, cutover.id, CUTOVER_NOW);
    await p.freeze(cutover.id);
    const activate = async () => activateErpArea(p.owner, cutover.id, { area: 'FILINGS', expectedVersion: await p.version(cutover.id) }, CUTOVER_NOW);
    expect(await reasonOf(activate())).toBe('ERP_CUTOVER_NOT_SIGNED');
    await p.sign(cutover.id);
    // What was signed says which checklist it was.
    const { freezeJson } = await prisma.erpCutover.findUniqueOrThrow({ where: { id: cutover.id }, select: { freezeJson: true } });
    expect(freezeJson).toMatchObject({ setupKind: 'BY_HAND', areas: ['FILINGS'] });
    await activate();
    await expect(mayFile(bookId)).resolves.not.toThrow();
}, 60_000);

it('keeps the full checklist, and its frozen content, as they were', async () => {
    const { id } = await p.signed({ areas: ['FILINGS'] });
    const row = await prisma.erpCutover.findUniqueOrThrow({ where: { id }, select: { setupKind: true, freezeJson: true } });
    expect(row.setupKind).toBe('FULL');
    expect(Object.keys(row.freezeJson as object)).not.toContain('setupKind');
}, 60_000);

it('refuses what the shorter checklist does not cover, by name', async () => {
    const bookId = await p.book();
    const ask = (over: Record<string, unknown>) => reasonOf(p.plan(bookId, { ...BY_HAND, ...over }));
    expect(await ask({ areas: ['FILINGS', 'PAYROLL'] })).toBe('ERP_CUTOVER_BY_HAND_AREAS');
    expect(await ask({ formerSystemLabel: 'Former books' })).toBe('ERP_CUTOVER_BY_HAND_FORMER');
    expect(await ask({ withCrm: true })).toBe('ERP_CUTOVER_BY_HAND_CRM');
    expect(await ask({ setupKind: 'SHORT' })).toBe('ERP_FIELD_INVALID');
    expect(await prisma.erpCutover.count({ where: { tenantId: p.w.T1, bookId } })).toBe(0);
});

it('takes the same command with another checklist for another command', async () => {
    const bookId = await p.book();
    const commandId = cutoverCommand();
    await p.plan(bookId, { ...BY_HAND, commandId });
    expect((await p.plan(bookId, { ...BY_HAND, commandId })).replayed).toBe(true);
    expect(await reasonOf(p.plan(bookId, { ...BY_HAND, setupKind: 'FULL', commandId }))).toBe('ERP_CUTOVER_COMMAND_REUSED');
});

it('is held by the database for every writer', async () => {
    const bookId = await p.book();
    const { cutover } = await p.plan(bookId, BY_HAND);
    const write = (sql: string) => prisma.$executeRawUnsafe(sql, cutover.id);
    await expect(write(`UPDATE "ErpCutover" SET "setupKind" = 'FULL', "version" = "version" + 1 WHERE "id" = $1`)).rejects.toThrow(/ERP_CUTOVER_FIXED/);
    await expect(prisma.erpCutoverDomain.create({ data: { tenantId: p.w.T1, cutoverId: cutover.id, bookId, domain: 'PAYROLL' } })).rejects.toThrow(/ERP_CUTOVER_BY_HAND_AREAS/);
    await expect(prisma.erpCutover.create({
        data: {
            tenantId: p.w.T1, bookId, cutoverNo: 9, cutoverDay: new Date('2026-06-01'), setupKind: 'BY_HAND', formerSystemLabel: 'Former books',
            createKey: cutoverCommand(), createFingerprint: 'a'.repeat(64), createdByUserId: p.w.user.clerk,
        },
    })).rejects.toThrow(/ErpCutover_setup_kind/);
});
