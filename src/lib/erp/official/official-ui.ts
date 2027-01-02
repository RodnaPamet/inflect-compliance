/** What the screens that offer an official file share (Inflect Business P32). Client-safe. */
import type { OfficialFileProblem, OfficialFileView } from '@/app-layer/usecases/erp/hr/official-files';

export type { OfficialFileView };
export const officialFilePath = (id: string): string => `/erp/hr/official-files/${id}`;

/** One file a person can have written: its button, where it is asked for and how. */
export interface OfficialFileChoice {
    readonly key: string;
    readonly label: string;
    readonly path: string;
    readonly body: unknown;
}

const PROBLEM_CODES = [
    'TOO_LONG', 'WRONG_LENGTH', 'NEGATIVE', 'NOT_A_NUMBER', 'LETTERS_NOT_ALLOWED', 'MISSING',
    'UNKNOWN_ELEMENT', 'MISSING_ELEMENT', 'TOO_MANY', 'WRONG_ORDER', 'BAD_VALUE', 'TEXT_NOT_ALLOWED', 'NOT_WELL_FORMED',
] as const;

/** The problems a refusal carries, read defensively: it is an answer off the wire. */
export function problemsIn(details: Readonly<Record<string, unknown>> | null): OfficialFileProblem[] {
    const raw = details?.problems;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((p: unknown) => {
        const { field, code, about } = (p ?? {}) as Partial<Record<keyof OfficialFileProblem, unknown>>;
        if (typeof field !== 'string' || typeof code !== 'string' || !(PROBLEM_CODES as readonly string[]).includes(code)) return [];
        // The last step of an XML path names the field; the steps before it only say where it stands.
        return [{ field: field.split('/').filter(Boolean).pop() ?? field, code, ...(typeof about === 'string' ? { about } : {}) }];
    });
}

/** What a file needs and nobody has recorded, by the names the form uses. */
export const DETAIL_FIELDS = [
    'taxpayerId', 'region', 'municipality', 'city', 'postCode', 'street', 'phone', 'email', 'noiOffice', 'firstName', 'middleName', 'familyName', 'position',
    'personAddress', 'personAccount', 'serviceStatement', 'registerNumber', 'changedOn',
    'registerBasis', 'contractSignedOn', 'personNames', 'activityCode', 'workplaceCode', 'hoursBasis', 'startOn', 'endReason', 'usedLeaveDays', 'serviceTime',
] as const;
export function missingIn(details: Readonly<Record<string, unknown>> | null): (typeof DETAIL_FIELDS)[number][] {
    const raw = details?.fields;
    return Array.isArray(raw) ? DETAIL_FIELDS.filter((f) => raw.includes(f)) : [];
}
