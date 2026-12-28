/**
 * WHAT IS TYPED INTO ONE LINE of a test count (Infleqt Audit 7b), before it goes: the
 * same rules the server asks (`usecases/audit-inventory-counting.ts`), so a person in
 * a store room with no signal hears of a mistake at once and not an hour later.
 *
 * Pure.
 */
import { toMillionths } from '@/lib/audit-datasets/kinds';
import { hasQuantity, readQuantity, remarksOf, type EntryKind, type LineState, type QuantityRefusal, type RemarkCode } from './count';
import { knownWith, type KnownLine, type WaitingNumber, type WaitingWords } from './waiting-numbers';

export const TYPED_KINDS = ['COUNTED', 'CHECKED_OTHERWISE', 'NOT_COUNTED'] as const;
export type TypedKind = (typeof TYPED_KINDS)[number];

export interface EntryDraft {
    kind: TypedKind;
    typed: string;
    notClients: string;
    damaged: string;
    cameIn: string;
    wentOut: string;
    spot: string;
    note: string;
    remarkCode: RemarkCode | null;
    /** The saved part this one corrects. */
    corrects: string | null;
}
export const EMPTY_DRAFT: EntryDraft = { kind: 'COUNTED', typed: '', notClients: '', damaged: '', cameIn: '', wentOut: '', spot: '', note: '', remarkCode: null, corrects: null };

export type FigureField = 'typed' | 'notClients' | 'damaged' | 'cameIn' | 'wentOut';
export interface DraftProblem {
    field: FigureField | 'remarkCode' | 'note';
    why: QuantityRefusal | 'PARTS_OVER_QUANTITY' | 'REMARK_NEEDED' | 'NOTE_NEEDED';
}
const DETAILS = ['notClients', 'damaged', 'cameIn', 'wentOut'] as const;

/** The first thing that stops it. Null: it can go. */
export function problemOf(draft: EntryDraft): DraftProblem | null {
    if (hasQuantity(draft.kind)) {
        const counted = readQuantity(draft.typed);
        if (!counted.ok) return { field: 'typed', why: counted.reason };
        const read = DETAILS.map((field) => ({ field, of: readQuantity(draft[field]) }));
        const wrong = read.find(({ of }) => !of.ok && of.reason !== 'EMPTY');
        if (wrong && !wrong.of.ok) return { field: wrong.field, why: wrong.of.reason };
        const [notClients, damaged] = read.map(({ of }) => (of.ok ? toMillionths(of.value) : BigInt(0)));
        if (notClients! + damaged! > toMillionths(counted.value)) return { field: 'notClients', why: 'PARTS_OVER_QUANTITY' };
    }
    if (remarksOf(draft.kind, draft.corrects !== null).needed && draft.remarkCode === null) return { field: 'remarkCode', why: 'REMARK_NEEDED' };
    if (draft.remarkCode === 'OTHER' && draft.note.trim() === '') return { field: 'note', why: 'NOTE_NEEDED' };
    return null;
}

export interface TypedWhere {
    countedOn: string;
    /** The clock of the phone. Null from a paper sheet, which does not say. */
    countedAt: string | null;
    fromPaper: boolean;
    commandKey: string;
    typedAt: number;
}
type Entered = { number: WaitingNumber; words: WaitingWords };

function waitingOf(kind: EntryKind, line: KnownLine & { id: string }, ahead: readonly WaitingNumber[], where: TypedWhere, draft: EntryDraft): Entered {
    const known = knownWith(line, ahead);
    const quantity = hasQuantity(kind);
    const words = { note: draft.note.trim() || null, spot: quantity ? draft.spot.trim() || null : null };
    return {
        number: {
            ...where,
            lineId: line.id,
            kind,
            typed: quantity ? draft.typed.trim() : null,
            notClients: quantity ? draft.notClients.trim() : '',
            damaged: quantity ? draft.damaged.trim() : '',
            cameIn: quantity ? draft.cameIn.trim() : '',
            wentOut: quantity ? draft.wentOut.trim() : '',
            remarkCode: draft.remarkCode,
            round: known.round,
            again: false,
            knownParts: known.parts,
            replacesEntryId: draft.corrects,
            hadWords: words.note !== null || words.spot !== null,
            refused: null,
        },
        words,
    };
}

/** What is typed as it waits and is sent. `ahead`: this person's own that wait on the same line. */
export const enter = (draft: EntryDraft, line: KnownLine & { id: string }, ahead: readonly WaitingNumber[], where: TypedWhere): Entered => waitingOf(draft.kind, line, ahead, where, draft);
/** "Count it again", or "this line should not be here". */
export const mark = (kind: 'ASKED_AGAIN' | 'WITHDRAWN', line: KnownLine & { id: string }, ahead: readonly WaitingNumber[], where: TypedWhere): Entered => waitingOf(kind, line, ahead, where, EMPTY_DRAFT);

/** The figures of a number that is taken back into the field. The words with it, when the page still has them. */
export const draftOf = (number: WaitingNumber, words: WaitingWords | null): EntryDraft => ({
    kind: number.kind === 'CHECKED_OTHERWISE' || number.kind === 'NOT_COUNTED' ? number.kind : 'COUNTED',
    typed: number.typed ?? '',
    notClients: number.notClients,
    damaged: number.damaged,
    cameIn: number.cameIn,
    wentOut: number.wentOut,
    spot: words?.spot ?? '',
    note: words?.note ?? '',
    remarkCode: number.remarkCode,
    corrects: number.replacesEntryId,
});

/** A line as it will be once what waits is saved. One that was not accepted changes nothing yet. */
export function stateWith(state: LineState, ahead: readonly WaitingNumber[]): LineState {
    return ahead.reduce<LineState>((now, { kind, refused }) => {
        if (refused !== null) return now;
        if (hasQuantity(kind)) return 'COUNTED';
        if (kind === 'NOT_COUNTED') return now === 'COUNTED' ? now : 'NOT_COUNTED';
        return kind === 'WITHDRAWN' ? 'WITHDRAWN' : 'TO_COUNT';
    }, state);
}
