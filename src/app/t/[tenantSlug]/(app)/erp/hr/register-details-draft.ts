/**
 * What a person types for the register's file while a record is prepared
 * (Inflect Business P32.2), and the body the API takes. Pure.
 *
 * An empty field is left out, and the server then keeps what the event's last
 * record said. `fresh` sends it as null instead, which forgets it.
 */
import type { EmploymentEventKind, RegisterFactKind } from '@/lib/erp/hr/deadlines';
import { isServiceTime } from '@/lib/erp/hr/register-codes';
import type { RegisterDetailsInput } from '@/lib/erp/hr/wire';
import { wholeNumber } from './hr-ui';

/** Each as typed. */
export interface ServiceDraft {
    readonly years: string;
    readonly months: string;
    readonly days: string;
}
const NO_SERVICE: ServiceDraft = { years: '', months: '', days: '' };

export interface RegisterDetailsDraft {
    first: string;
    middle: string;
    family: string;
    garnishment: '' | 'YES' | 'NO';
    reasonCode: string;
    usedLeaveDays: string;
    serviceTime: ServiceDraft;
    otherTime: ServiceDraft;
    compensation222On: string;
    compensation106On: string;
    /** Why an accepted record is corrected: a mistake when empty. */
    because: '' | RegisterFactKind;
    becauseOn: string;
    fresh: boolean;
}

export const EMPTY_DETAILS: RegisterDetailsDraft = {
    first: '', middle: '', family: '', garnishment: '', reasonCode: '', usedLeaveDays: '', serviceTime: NO_SERVICE, otherTime: NO_SERVICE,
    compensation222On: '', compensation106On: '', because: '', becauseOn: '', fresh: false,
};

export type DetailsProblem = 'names' | 'usedLeaveDays' | 'serviceTime' | 'otherTime' | 'becauseOn';

/** `ггммдд`, null when nothing was typed, and undefined when it is no length of service. */
function serviceText({ years, months, days }: ServiceDraft): string | null | undefined {
    const parts = [years, months, days];
    if (parts.every((p) => p.trim() === '')) return null;
    const text = parts.map((p) => (/^\d{0,2}$/.test(p.trim()) ? p.trim().padStart(2, '0') : 'x')).join('');
    return isServiceTime(text) ? text : undefined;
}

export function detailsOf(d: RegisterDetailsDraft, eventKind: EmploymentEventKind): { input: RegisterDetailsInput } | { problem: DetailsProblem } {
    const [first, middle, family] = [d.first.trim(), d.middle.trim(), d.family.trim()];
    const named = first !== '' || middle !== '' || family !== '';
    if (named && (first === '' || family === '')) return { problem: 'names' };
    const usedLeaveDays = d.usedLeaveDays.trim() === '' ? null : (wholeNumber(d.usedLeaveDays, 366) ?? undefined);
    const serviceTime = serviceText(d.serviceTime);
    const otherTime = serviceText(d.otherTime);
    if (usedLeaveDays === undefined) return { problem: 'usedLeaveDays' };
    if (serviceTime === undefined) return { problem: 'serviceTime' };
    if (otherTime === undefined) return { problem: 'otherTime' };
    if (d.because && !d.becauseOn) return { problem: 'becauseOn' };

    const typed = {
        reasonCode: d.reasonCode || null, usedLeaveDays, serviceTime, otherTime, compensation222On: d.compensation222On || null, compensation106On: d.compensation106On || null,
    };
    const end = d.fresh ? typed : Object.fromEntries(Object.entries(typed).filter(([, v]) => v !== null));
    return {
        input: {
            ...(named ? { names: { first, middle: middle || null, family } } : d.fresh ? { names: null } : {}),
            ...(d.garnishment ? { garnishment: d.garnishment === 'YES' } : d.fresh ? { garnishment: null } : {}),
            ...(eventKind === 'TERMINATION' && Object.keys(end).length > 0 ? { end } : {}),
            ...(d.because ? { because: { kind: d.because, on: d.becauseOn } } : {}),
        },
    };
}
