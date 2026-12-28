/** What is typed into a line of a test count, before it goes (Infleqt Audit 7b). */
import { EMPTY_DRAFT, draftOf, draftOfEntry, enter, mark, problemOf, stateWith, type EntryDraft } from '@/lib/audit-inventory/entry-draft';

const draft = (over: Partial<EntryDraft> = {}): EntryDraft => ({ ...EMPTY_DRAFT, typed: '12*48+6', ...over });
const where = { countedOn: '2025-12-31', countedAt: '2025-12-31T16:05:00.000Z', fromPaper: false, commandKey: 'k', typedAt: 1 };
const line = { id: 'pan', round: 1, parts: 1 };

describe('what stops it', () => {
    it.each<[string, Partial<EntryDraft>, unknown]>([
        ['nothing', {}, null],
        ['zero is a count', { typed: '0' }, null],
        ['no number', { typed: ' ' }, { field: 'typed', why: 'EMPTY' }],
        ['letters', { typed: '12a' }, { field: 'typed', why: 'NOT_A_QUANTITY' }],
        ['1,000 means thousands to whoever types it', { typed: '1,000' }, { field: 'typed', why: 'MEANS_THOUSANDS' }],
        ['a detail that is no number', { damaged: '-1' }, { field: 'damaged', why: 'NOT_A_QUANTITY' }],
        ['more set apart than counted', { typed: '10', notClients: '6', damaged: '5' }, { field: 'notClients', why: 'PARTS_OVER_QUANTITY' }],
        ['as much set apart as counted', { typed: '10', notClients: '6', damaged: '4' }, null],
        ['a correction without a reason', { corrects: 'e-1' }, { field: 'remarkCode', why: 'REMARK_NEEDED' }],
        ['a correction with one', { corrects: 'e-1', remarkCode: 'TYPING_MISTAKE' }, null],
        ['not counted without a reason', { kind: 'NOT_COUNTED', typed: '' }, { field: 'remarkCode', why: 'REMARK_NEEDED' }],
        ['another reason without words', { kind: 'NOT_COUNTED', typed: '', remarkCode: 'OTHER', note: ' ' }, { field: 'note', why: 'NOTE_NEEDED' }],
        ['checked another way asks for a number too', { kind: 'CHECKED_OTHERWISE', typed: '', remarkCode: 'LATER_SALE' }, { field: 'typed', why: 'EMPTY' }],
    ])('%s', (_, over, problem) => {
        expect(problemOf(draft(over))).toEqual(problem);
    });
});

it('goes as it was typed, with what this person knows of the line and its words apart', () => {
    const first = enter(draft({ note: ' Behind the door ', spot: 'Shelf 2' }), line, [], where);
    expect(first).toEqual({
        number: {
            ...where, lineId: 'pan', kind: 'COUNTED', typed: '12*48+6', notClients: '', damaged: '', cameIn: '', wentOut: '', remarkCode: null, round: 1, again: false, knownParts: 1, replacesEntryId: null, hadWords: true, refused: null,
        },
        words: { note: 'Behind the door', spot: 'Shelf 2' },
    });
    // The next one of the line counts the first.
    expect(enter(draft(), line, [first.number], where).number.knownParts).toBe(2);
    // Another count is asked for: what follows is the first of its round.
    const again = mark('ASKED_AGAIN', line, [], where).number;
    expect(again).toMatchObject({ kind: 'ASKED_AGAIN', typed: null, round: 1, hadWords: false });
    expect(enter(draft(), line, [again], where).number).toMatchObject({ round: 2, knownParts: 0 });
});

it('a line that could not be counted sends no figures that were typed before', () => {
    const { number, words } = enter(draft({ kind: 'NOT_COUNTED', damaged: '3', spot: 'Yard', remarkCode: 'NO_ACCESS' }), line, [], where);
    expect(number).toMatchObject({ kind: 'NOT_COUNTED', typed: null, damaged: '', hadWords: false });
    expect(words).toEqual({ note: null, spot: null });
});

it('comes back into the field as it was typed', () => {
    const typed = draft({ damaged: '2', note: 'Wet', spot: 'Yard', remarkCode: 'TYPING_MISTAKE', corrects: 'e-1', asOf: { countedOn: '2025-12-30', countedAt: null, fromPaper: true } });
    const { number, words } = enter(typed, line, [], where);
    expect(draftOf(number, words)).toEqual(typed);
    expect(draftOf(number, null)).toEqual({ ...typed, note: '', spot: '' });
});

it('a saved number is corrected with all that was said of it, and for its own day', () => {
    const entry = { id: 'e-1', kind: 'COUNTED' as const, quantity: '40', typedAs: '3*12+4', notClients: '2', damaged: '0', cameIn: '3', wentOut: '0', spot: 'Shelf 2', note: 'Wet', remarkCode: null, countedOn: '2025-12-30', countedAt: '2025-12-30T10:00:00.000Z', fromPaper: true };
    const { number, words } = enter({ ...draftOfEntry(entry), typed: '41', remarkCode: 'TYPING_MISTAKE' }, line, [], where);
    expect(number).toMatchObject({ typed: '41', notClients: '2', damaged: '', cameIn: '3', wentOut: '', replacesEntryId: 'e-1', countedOn: '2025-12-30', countedAt: '2025-12-30T10:00:00.000Z', fromPaper: true, commandKey: 'k' });
    expect(words).toEqual({ note: 'Wet', spot: 'Shelf 2' });
    // Counted again is counted now.
    expect(enter({ ...draftOfEntry(entry), remarkCode: 'COUNTED_AGAIN' }, line, [], where).number).toMatchObject({ typed: '3*12+4', ...where });
    // How it was checked stays; why a count is corrected is asked.
    expect(draftOfEntry({ ...entry, kind: 'CHECKED_OTHERWISE', remarkCode: 'LATER_SALE' })).toMatchObject({ kind: 'CHECKED_OTHERWISE', remarkCode: 'LATER_SALE' });
    expect(draftOfEntry({ ...entry, kind: 'NOT_COUNTED', quantity: null, typedAs: null, remarkCode: 'NO_ACCESS' })).toMatchObject({ kind: 'NOT_COUNTED', typed: '', remarkCode: 'NO_ACCESS' });
});

it('a line is what it will be once what waits is saved', () => {
    const [part, none, again, gone] = [enter(draft(), line, [], where).number, enter(draft({ kind: 'NOT_COUNTED', remarkCode: 'NO_ACCESS' }), line, [], where).number, mark('ASKED_AGAIN', line, [], where).number, mark('WITHDRAWN', line, [], where).number];
    expect(stateWith('TO_COUNT', [])).toBe('TO_COUNT');
    expect(stateWith('TO_COUNT', [part])).toBe('COUNTED');
    expect(stateWith('TO_COUNT', [part, none])).toBe('COUNTED');
    expect(stateWith('TO_COUNT', [none])).toBe('NOT_COUNTED');
    expect(stateWith('COUNTED', [again])).toBe('TO_COUNT');
    expect(stateWith('COUNTED', [again, part])).toBe('COUNTED');
    expect(stateWith('TO_COUNT', [gone])).toBe('WITHDRAWN');
    expect(stateWith('TO_COUNT', [{ ...part, refused: { reason: 'COUNT_SET_ASIDE', round: null, parts: null, areMine: false } }])).toBe('TO_COUNT');
});
