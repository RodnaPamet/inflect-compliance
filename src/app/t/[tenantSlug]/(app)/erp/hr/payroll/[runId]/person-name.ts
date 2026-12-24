import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';

/** What a screen calls somebody on this run: their name, else their employment number. */
export function personName(run: Pick<PayRunView, 'people'>, employmentId: string): string {
    const person = run.people.find((p) => p.employmentId === employmentId);
    return person ? (person.name ?? person.employmentNumber) : employmentId;
}
