/**
 * A month of payroll on its way to НАП, for the filing hardening review
 * (Inflect Business P24.H). Every step is the usecase a person reaches.
 * Synthetic people, and nothing leaves.
 */
import { createHash, randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { voidShift } from '@/app-layer/usecases/erp/hr/shifts';
import { addErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { approveDeclaration, prepareDeclaration, submitDeclaration, type DeclarationReceipt } from '@/app-layer/usecases/erp/hr/declarations/declarations';
import { handOffAttempts, prepareDeclarationAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { saveDeclarationEmployer } from '@/app-layer/usecases/erp/hr/declarations/details';
import { recordAttemptStep } from '@/app-layer/usecases/erp/hr/declarations/steps';
import { readDeclarationMonth } from '@/app-layer/usecases/erp/hr/declarations/views';
import { asDate } from './erp-hr-fixtures';
import type { PaidPerson, PersonOptions } from './erp-payroll-fixtures';
import { openPayoutShop, type PayoutShop } from './erp-payroll-payments';

export const JULY = '2026-07';
export const sha = (text: string) => createHash('sha256').update(text).digest('hex');
export const cmd = () => randomUUID();
/**
 * НАП's leave to correct a month after 30 April of the next year. With it, what
 * these suites file on a real clock does not start to be refused on a day in 2027.
 */
export const PERMISSION = 'SYN-PERMISSION';
export type Kind = 'CONTRIBUTIONS' | 'TAX';
export type Service = 'NAP_D1' | 'NAP_D6';
export interface Tried { readonly id: string; readonly version: number; readonly service: string; readonly status: string }
export interface Answer {
    readonly codes?: string[];
    readonly records?: Array<{ recordId: string; outcome: 'ACCEPTED' | 'REJECTED'; codes?: string[] }>;
}

export interface FilingShop {
    readonly w: PayoutShop;
    readonly people: readonly PaidPerson[];
    readonly authorityId: string;
    prepare(kind?: Kind, more?: { increaseBasis?: 'PAY_FOR_MONTH' | 'ADDITIONAL_INCOME'; commandId?: string }, by?: RequestContext): Promise<DeclarationReceipt>;
    approved(d: DeclarationReceipt): Promise<DeclarationReceipt>;
    ready(declarationId: string, commandId?: string): Promise<Record<string, Tried>>;
    handOff(attempts: readonly Tried[], commandId?: string): Promise<Record<string, Tried>>;
    receipt(a: Tried, incomingNumber: string, receivedAt?: Date): Promise<Tried & { replayed: boolean }>;
    decide(a: Tried, outcome: 'ACCEPTED' | 'PARTLY_ACCEPTED' | 'REJECTED', more?: Answer): Promise<Tried & { replayed: boolean }>;
    notSent(a: Tried): Promise<Tried>;
    /** Handed off and received, each form under its own number. */
    filed(declarationId: string, label: string): Promise<Record<string, Tried>>;
    /** Filed and answered whole. */
    accepted(declarationId: string, label: string): Promise<void>;
    month(kind?: Kind): ReturnType<typeof readDeclarationMonth>;
    /** A correction run that pays somebody more, posted. */
    raise(person: PaidPerson, amount: string): Promise<void>;
    /** A correction run after a worked day turns out to have been unpaid leave. */
    lower(person: PaidPerson, day: string): Promise<void>;
    /** Every amount to pay, as it stands. */
    payments(): Promise<ReadonlyArray<{ id: string; version: number; obligationStatus: string; amountMinor: number }>>;
    close(): Promise<void>;
}

export async function openFilingShop(prisma: PrismaClient, label: string, names: readonly string[], options: Readonly<Record<string, PersonOptions>> = {}): Promise<FilingShop> {
    const w = await openPayoutShop(prisma, label);
    const { shop, clerk, approver, bookId, tenantId } = w;
    const people: PaidPerson[] = [];
    for (const name of names) people.push(await shop.person(name, options[name]));
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    await shop.pay(JULY);
    await saveDeclarationEmployer(clerk, bookId, { activityRow: '64', expectedVersion: null });
    const authorityId = await shop.ws.addAuthority('SOCIAL_INSURANCE_DECLARATION');
    const correct = async (on = '2026-09-04') => {
        const run = await shop.decide(await prepareErpPayRunCorrection(shop.preparer, { bookId, periodCode: JULY, paymentOn: on, withholdingOn: on, commandId: cmd() }), { acknowledgeSmallGroup: true, acknowledgeIsolated: true });
        await postErpPayRun(shop.preparer, run.id);
    };
    const byService = (rows: readonly Tried[]) => Object.fromEntries(rows.map((a) => [a.service, a]));

    const s: FilingShop = {
        w, people, authorityId,
        prepare: (declarationKind = 'CONTRIBUTIONS', more = {}, by = clerk) => prepareDeclaration(by, { bookId, declarationKind, periodLabel: JULY, permissionReference: PERMISSION, commandId: cmd(), ...more }),
        async approved(d) {
            const sent = await submitDeclaration(clerk, d.id, { expectedVersion: d.version });
            return approveDeclaration(approver, d.id, { expectedVersion: sent.version, contentHash: sent.contentHash, acceptedWarnings: sent.warningCodes });
        },
        ready: async (declarationId, commandId = cmd()) => byService((await prepareDeclarationAttempts(clerk, { declarationId, authorityId, ownerUserId: clerk.userId as string, commandId })).attempts),
        handOff: async (attempts, commandId = cmd()) => byService((await handOffAttempts(clerk, { attempts: attempts.map((a) => ({ attemptId: a.id, expectedVersion: a.version })), commandId })).attempts),
        receipt: (a, incomingNumber, receivedAt = new Date()) =>
            recordAttemptStep(clerk, a.id, { step: 'RECEIPT', expectedVersion: a.version, incomingNumber, receivedAt: receivedAt.toISOString(), acquisition: 'PORTAL', commandId: cmd() }),
        decide: (a, outcome, more = {}) =>
            recordAttemptStep(clerk, a.id, { step: 'DECISION', expectedVersion: a.version, outcome, decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: sha('notice'), commandId: cmd(), ...more }),
        notSent: (a) => recordAttemptStep(clerk, a.id, { step: 'NOT_SENT', expectedVersion: a.version, code: a.status === 'READY' ? 'NOT_SUBMITTED' : 'NOT_IN_PORTAL', evidenceSha256: sha('list'), commandId: cmd() }),
        async filed(declarationId, number) {
            const handed = await s.handOff(Object.values(await s.ready(declarationId)));
            const got: Tried[] = [];
            for (const a of Object.values(handed)) got.push(await s.receipt(a, `${number}-${a.service}`));
            return byService(got);
        },
        async accepted(declarationId, number) {
            for (const a of Object.values(await s.filed(declarationId, number))) await s.decide(a, 'ACCEPTED');
        },
        month: (declarationKind = 'CONTRIBUTIONS') => readDeclarationMonth(clerk, { bookId, declarationKind, periodLabel: JULY }),
        async raise(person, amount) {
            await addErpPayComponent(shop.preparer, person.id, { componentKind: 'BONUS', label: 'Synthetic', amount, fromPeriod: JULY, toPeriod: JULY, sourceReference: 'SYN-COMP', commandId: cmd() });
            await correct();
        },
        async lower(person, day) {
            const { version } = await getTimeMonth(shop.preparer, JULY, { bookId });
            await reopenTimeMonth(shop.preparer, JULY, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
            const shift = await prisma.erpShift.findFirstOrThrow({ where: { employmentId: person.id, workedOn: asDate(day), shiftStatus: { not: 'VOIDED' } } });
            await voidShift(shop.hr, shift.id, { expectedVersion: shift.version });
            const asked = await prisma.erpAbsence.create({
                data: { tenantId, employmentId: person.id, absenceKind: 'UNPAID_LEAVE', startsOn: asDate(day), endsOn: asDate(day), workingDays: 1, requestedByUserId: shop.hr.userId as string },
            });
            await prisma.erpAbsence.update({ where: { id: asked.id }, data: { absenceStatus: 'APPROVED', decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(), version: 2 } });
            await shop.approveMonth(JULY);
            await correct();
        },
        payments: () => prisma.erpPaymentObligation.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, version: true, obligationStatus: true, amountMinor: true } }),
        async close() {
            const mine = { where: { tenantId } };
            await prisma.erpDeclarationProtocol.deleteMany(mine);
            await prisma.erpDeclarationEmployerDetail.deleteMany(mine);
            await prisma.erpInsuredPersonDetail.deleteMany(mine);
            await w.close();
        },
    };
    return s;
}

/** Every record of a declaration answered, these refused and the rest taken. */
export const results = (records: ReadonlyArray<{ id: string }>, refused: readonly string[]) =>
    records.map((r) => ({ recordId: r.id, outcome: refused.includes(r.id) ? 'REJECTED' as const : 'ACCEPTED' as const, codes: refused.includes(r.id) ? ['E-104'] : [] }));

/** What the database answers to a change made as this role: rows changed, or the guard, grant or check that refused. */
export async function writeAs(prisma: PrismaClient, tenantId: string, sql: string, as: 'owner' | 'app_user'): Promise<string> {
    try {
        return await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', '${tenantId}', true), set_config('app.held_modules', 'ERP', true)`);
            if (as === 'app_user') await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
            return `changed ${await tx.$executeRawUnsafe(sql)}`;
        });
    } catch (err) {
        const text = String((err as Error).message);
        return /(ERP_[A-Z_]+)/.exec(text)?.[1] ?? (/permission denied/.test(text) ? 'denied' : /violates check constraint "([^"]+)"/.exec(text)?.[1] ?? text.slice(-200));
    }
}
