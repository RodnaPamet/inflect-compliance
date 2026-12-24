/**
 * A company on its way to ERP (Inflect Business P27.3), for the suites that walk
 * a cutover step by step. What other parts of P27 make (an accepted migration, a
 * certificate of a compared month, the drills) is written as rows; every step of
 * the cutover itself is the usecase a person would use.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { grantRestricted } from './erp-bank-fixture';
import { ledgerWorld } from './erp-ledger-fixture';
import { rawRows } from './erp-raw-rows';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { answerErpCutoverItem, refreshErpCutoverChecklist, type AnswerCutoverItemInput } from '@/app-layer/usecases/erp/cutover/checklist';
import { planErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';
import { freezeErpCutover } from '@/app-layer/usecases/erp/cutover/freeze';
import { signErpCutover } from '@/app-layer/usecases/erp/cutover/signatures';
import { getErpCutover } from '@/app-layer/usecases/erp/cutover/views';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import { ERP_CUTOVER_DRILLS, ERP_CUTOVER_FILING_DRILLS } from '@/lib/erp/cutover/plan';

export const CUTOVER_DAY = '2026-06-01';
/** Two weeks after the cutover day, in the morning. */
export const CUTOVER_NOW = new Date('2026-06-15T09:00:00.000Z');
export const cutoverCommand = () => `cutover-${randomUUID()}`;
const hash = 'a'.repeat(64);
const before = new Date('2026-05-20T08:00:00.000Z');

/** What a suite about cutovers leaves behind. Triggers are off for the delete, so the order does not matter. */
const TABLES = [
    'ErpCutoverSignature', 'ErpCutoverItem', 'ErpCutoverDomain', 'ErpCutover', 'ErpCutoverDrill', 'ErpParallelCertificate', 'ErpMigrationPack', 'ErpNumberFloor',
    'ErpRoutedSource', 'ErpIssuerRoute', 'ErpRehearsalWorkspace', 'ModuleDispatchHold', 'ModuleOutboxEvent', 'ErpCloseRun', 'ErpCloseApproverSetting', 'ErpWarehouseBook', 'ErpSalesDocument',
    'ErpPaymentInstruction', 'ErpLostEffect', 'ErpPaymentBatch', 'ErpFilingAttempt', 'ErpFilingObligation', 'ErpPayRun', 'ErpStockMovement', 'ErpStockAuthority', 'ErpStockActivation', 'ErpBin', 'ErpWarehouse', 'ErpUnit',
    'TaskReminder', 'TaskLink', 'Task', 'TaskKeySequence', 'Risk', 'Control', 'Audit',
];

export interface PlanOver {
    areas?: readonly ErpArea[];
    cutoverDay?: string;
    formerSystemLabel?: string | null;
    withCrm?: boolean;
    commandId?: string;
}

export async function cutoverPath(prisma: PrismaClient, prefix: string) {
    const w = ledgerWorld(prisma, prefix);
    await w.setUp();
    for (const id of [w.user.owner, w.user.controller]) await grantRestricted(prisma, w.T1, id, ['erp.payroll_view', 'erp.treasury_view']);
    const owner = await w.ctxOf(w.T1, 'owner');
    const controller = await w.ctxOf(w.T1, 'controller');
    const clerk = await w.ctxOf(w.T1, 'clerk');
    let bookNo = 0;

    const book = async (openingPeriod = '2026-05'): Promise<string> =>
        (await createErpBook(owner, { code: `C${++bookNo}`, entityLabel: 'Company', taxpayerId: '123456789', openingPeriod })).id;

    /** What the system lines read: an accepted migration, one compared month and every drill. */
    async function prove(bookId: string, over: { periodCode?: string } = {}): Promise<void> {
        const T = { tenantId: w.T1, bookId };
        await rawRows(prisma, [
            ['ErpMigrationPack', {
                ...T, contract: 'inflect-erp-migration/1', sourceCurrency: 'EUR', packStatus: 'ACCEPTED', manifestHash: hash, signedByUserId: w.user.clerk, signedAt: before,
                readingHash: hash, acceptedByUserId: w.user.controller, acceptedAt: before,
            }],
            ['ErpParallelCertificate', { ...T, periodCode: over.periodCode ?? '2026-05', certificateHash: hash, certificateSeal: hash }],
            ...[...ERP_CUTOVER_DRILLS, ...ERP_CUTOVER_FILING_DRILLS].map((drillKind) => ['ErpCutoverDrill', {
                ...T, drillKind, drillOutcome: 'PASSED', startedAt: before, finishedAt: before, recordedByUserId: w.user.clerk, reviewedByUserId: w.user.controller, reviewedAt: before,
                reviewOutcome: 'CONFIRMED', evidenceReference: `DRILL-${drillKind}`,
            }] as const),
        ]);
    }

    const plan = async (bookId: string, over: PlanOver = {}, ctx: RequestContext = clerk, now = CUTOVER_NOW) =>
        planErpCutover(ctx, bookId, { cutoverDay: CUTOVER_DAY, areas: ['SALES'], formerSystemLabel: 'Former books', withCrm: false, commandId: cutoverCommand(), ...over }, now);
    const view = (id: string, ctx: RequestContext = owner, now = CUTOVER_NOW) => getErpCutover(ctx, id, now);
    const item = async (id: string, itemCode: string, itemSubject = '') => {
        const found = (await view(id)).items.find((i) => i.itemCode === itemCode && i.itemSubject === itemSubject);
        if (!found) throw new Error(`No line ${itemCode} ${itemSubject}`);
        return found;
    };
    const answer = async (id: string, itemCode: string, input: Partial<AnswerCutoverItemInput> = {}, itemSubject = '', ctx: RequestContext = clerk) => {
        const line = await item(id, itemCode, itemSubject);
        return answerErpCutoverItem(ctx, id, line.id, { answer: 'DONE', evidenceReference: `REF-${itemCode}`, expectedVersion: line.version, ...input }, CUTOVER_NOW);
    };
    /** Every line a person answers, answered. */
    async function answerAll(id: string, lastNumber = 120): Promise<void> {
        for (const line of (await view(id)).items.filter((i) => i.itemStatus === 'OPEN' && !i.systemChecked)) {
            const extra: Partial<AnswerCutoverItemInput> = line.itemCode === 'SERVICE_SIGN_OFF' ? { validUntil: '2026-12-31' }
                : line.itemCode === 'DEADLINE_OWNER' ? { ownerUserId: w.user.clerk, backupUserId: w.user.controller }
                    : line.itemCode === 'NUMBERS_CONTINUE' ? { lastNumber } : {};
            await answer(id, line.itemCode, extra, line.itemSubject);
        }
    }
    const version = async (id: string) => (await prisma.erpCutover.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
    const freeze = async (id: string, ctx: RequestContext = controller) => freezeErpCutover(ctx, id, { expectedVersion: await version(id) }, CUTOVER_NOW);
    /** Every part that is needed, signed: the controller's by the controller and the rest by the owner. */
    async function sign(id: string): Promise<void> {
        const now = await view(id);
        for (const capacity of now.missing) await signErpCutover(capacity === 'CONTROLLER' ? controller : owner, id, { capacity, freezeHash: now.freezeHash as string });
    }
    /** What the every-minute dispatcher and its jobs do: every event that waits is published and applied. */
    async function drain(): Promise<void> {
        const waiting = { tenantId: w.T1, module: 'ERP', heldBackAt: null } as const;
        await prisma.moduleOutboxEvent.updateMany({ where: { ...waiting, publishedAt: null }, data: { publishedAt: CUTOVER_NOW } });
        await prisma.moduleOutboxEvent.updateMany({ where: { ...waiting, consumedAt: null }, data: { consumedAt: CUTOVER_NOW } });
    }
    /** A book whose cutover is planned with every line met. */
    async function ready(over: PlanOver = {}, bookId?: string): Promise<{ id: string; bookId: string }> {
        const mine = bookId ?? await book();
        if (!bookId) await prove(mine);
        const { cutover } = await plan(mine, over);
        await answerAll(cutover.id);
        await drain();
        await refreshErpCutoverChecklist(clerk, cutover.id, CUTOVER_NOW);
        return { id: cutover.id, bookId: mine };
    }
    /** The same, frozen and signed by everybody. */
    async function signed(over: PlanOver = {}, bookId?: string): Promise<{ id: string; bookId: string }> {
        const made = await ready(over, bookId);
        await freeze(made.id);
        await sign(made.id);
        return made;
    }

    async function tearDown(): Promise<void> {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            for (const t of TABLES) await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = ANY($1)`, w.tenants);
        });
        await w.tearDown([]);
    }

    return { w, owner, controller, clerk, book, prove, plan, view, item, answer, answerAll, version, freeze, sign, drain, ready, signed, tearDown };
}
export type CutoverPath = Awaited<ReturnType<typeof cutoverPath>>;
