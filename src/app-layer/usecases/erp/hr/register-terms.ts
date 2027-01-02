/**
 * What the register holds of a contract, compared with what the contract says
 * now (Inflect Business P22.2).
 *
 * A correction opens no event of its own, so two questions need the versions
 * themselves: whether an event's accepted record still says what its contract
 * says, and whether an amendment nobody sent was corrected back to the terms
 * before it. The pay is read only to be compared: no caller gets it.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { canonicalJson } from '@/lib/canonical-json';
import { internal } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { versionInForce, type ContractTerms } from '@/lib/erp/hr/contracts';
import { remediationDeadline } from '@/lib/erp/hr/deadlines';
import type { HoursBasis } from '@/lib/erp/hr/register-codes';
import type { RegisterTerms } from '@/lib/erp/hr/wire';
import { contractTermsOf, contractTermsSelect } from './time-employments';

const comparedSelect = {
    ...contractTermsSelect, employmentId: true, signedOn: true, positionTitle: true, occupationCode: true, contractBasis: true,
    registerBasis: true, activityCode: true, workplaceCode: true, hoursBasis: true, baseSalary: true, salaryCurrency: true,
} satisfies Prisma.ErpEmploymentContractVersionSelect;

/** One version reduced to what comparing needs. */
interface ComparedVersion extends ContractTerms {
    /** The agreed terms a register record states, less its two days. */
    readonly terms: string;
    /** The same with the day it was signed and the day it takes effect, less the codes below. */
    readonly record: string;
    /** What only the register's file states. Null is "not recorded", never a term. */
    readonly codes: RegisterTerms;
}

const REGISTER_CODES = ['registerBasis', 'activityCode', 'workplaceCode', 'hoursBasis'] as const satisfies readonly (keyof RegisterTerms)[];

/** More versions than one employment ever has. */
const VERSIONS_MAX = 200;

async function comparedVersionsInTx(db: PrismaTx, tenantId: string, employmentIds: readonly string[]): Promise<Map<string, ComparedVersion[]>> {
    const of = new Map<string, ComparedVersion[]>(employmentIds.map((id) => [id, []]));
    if (of.size === 0) return of;
    const take = of.size * VERSIONS_MAX;
    const rows = await db.erpEmploymentContractVersion.findMany({
        where: { tenantId, employmentId: { in: [...of.keys()] } },
        select: comparedSelect,
        orderBy: { revision: 'asc' },
        take,
    });
    if (rows.length === take) throw internal('More contract versions than an employment can have.');
    for (const { employmentId, signedOn, positionTitle, occupationCode, contractBasis, baseSalary, salaryCurrency, registerBasis, activityCode, workplaceCode, hoursBasis: agreedBy, ...row } of rows) {
        const hoursBasis = agreedBy as HoursBasis | null;
        const v = contractTermsOf(row);
        // The start of the day and the break are kept for attendance only; no record states them.
        const terms = {
            positionTitle, occupationCode, contractBasis, termEndsOn: v.termEndsOn, workDays: [...v.workDays].sort((a, b) => a - b),
            dailyMinutes: v.dailyMinutes, annualLeaveDays: v.annualLeaveDays, baseSalary, salaryCurrency,
        };
        of.get(employmentId)?.push({
            ...v,
            terms: canonicalJson({ ...terms, activityCode, workplaceCode, hoursBasis }),
            record: canonicalJson({ ...terms, signedOn: dateAsDay(signedOn), effectiveFrom: v.effectiveFrom }),
            codes: { registerBasis, activityCode, workplaceCode, hoursBasis },
        });
    }
    return of;
}

/** A version and everything that corrected it, the one that holds last. */
export function correctionsOf<T extends { readonly id: string; readonly correctsVersionId: string | null }>(versions: readonly T[], versionId: string): T[] {
    const chain: T[] = [];
    for (let at = versions.find((v) => v.id === versionId); at; at = versions.find((v) => v.correctsVersionId === at?.id)) chain.push(at);
    return chain;
}

/**
 * Of these amendments, the ones whose contract now says what it said before
 * them. Only then does withdrawing the event leave nothing unregistered in force.
 */
export async function undoneAmendmentsInTx(
    db: PrismaTx,
    tenantId: string,
    amendments: ReadonlyArray<{ readonly id: string; readonly employmentId: string; readonly contractVersionId: string | null }>,
): Promise<Set<string>> {
    const versionsOf = await comparedVersionsInTx(db, tenantId, [...new Set(amendments.map((a) => a.employmentId))]);
    return new Set(
        amendments
            .filter((a) => {
                const versions = versionsOf.get(a.employmentId) ?? [];
                const chain = correctionsOf(versions, a.contractVersionId ?? '');
                const now = chain.at(-1);
                const before = now && versionInForce(versions.filter((v) => !chain.includes(v)), now.effectiveFrom);
                return before?.terms === now?.terms && now !== undefined;
            })
            .map((a) => a.id),
    );
}

/**
 * Say whether a registered event is owed a correcting record: it is while its
 * accepted record states other terms than the contract does now, or another
 * day for the start of work than the one the person started on. The rules name
 * no clock for that, so it takes the one a refusal has.
 */
export async function syncCorrectionOwedInTx(db: PrismaTx, tenantId: string, event: { readonly id: string; readonly today: string }): Promise<void> {
    const e = await db.erpEmploymentEvent.findFirst({
        where: { id: event.id, tenantId, status: 'REGISTERED' },
        select: {
            employmentId: true, contractVersionId: true, correctBy: true, eventKind: true,
            employment: { select: { status: true, registeredStartOn: true, actualStartOn: true } },
            submissions: { where: { status: 'ACCEPTED' }, select: { contractVersionId: true }, orderBy: { attempt: 'desc' }, take: 1 },
        },
    });
    if (!e?.contractVersionId) return;
    const versions = (await comparedVersionsInTx(db, tenantId, [e.employmentId])).get(e.employmentId) ?? [];
    const accepted = versions.find((v) => v.id === e.submissions[0]?.contractVersionId);
    const now = correctionsOf(versions, e.contractVersionId).at(-1);
    const { registeredStartOn: told, actualStartOn: started, status } = e.employment;
    const startMoved = e.eventKind === 'HIRE' && status === 'ACTIVE' && told !== null && started !== null && told.getTime() !== started.getTime();
    // A code recorded after the record was filed fills a gap; only one that says another thing is a correction.
    const saidOtherwise = accepted && now && REGISTER_CODES.some((c) => accepted.codes[c] !== null && accepted.codes[c] !== now.codes[c]);
    const owed = accepted?.record !== now?.record || saidOtherwise === true || startMoved;
    if (owed === (e.correctBy !== null)) return;
    await db.erpEmploymentEvent.update({
        where: { id: event.id },
        data: { correctBy: owed ? dayAsDate(remediationDeadline(event.today)) : null, version: { increment: 1 } },
        select: { id: true },
    });
}
