/**
 * What a person has under their hands in a status report's draft (Islestone module
 * 7.4b), and what a model's draft of its texts does to it (7.4d). Pure: the page keeps
 * one `Work` and changes it only through these functions.
 *
 * **Nothing a person wrote is lost.** A drafted text goes by itself into an empty field,
 * and over an earlier draft that nobody touched. Where a person's words stand, it waits
 * below the field until they ask for it, and then their words are kept and can be put
 * back. What they change in a drafted text is theirs too: taking the draft back leaves
 * it. Nothing is saved but by the person.
 *
 * **What is the model's** is said by where a field's text came from, never guessed from
 * its words: a field that was emptied is the person's again.
 */
import type { StatusReportData, StatusReportDraftedFrom, StatusReportSectionKey, StatusReportTextDraft } from '@/lib/pm/status/report-types';

type Key = StatusReportSectionKey;
export type Report = Pick<StatusReportData, 'version' | 'factsReadAt' | 'sections'>;

/** Which answer a field's text came from. */
interface Source {
    answerId: string;
    /** How many sections that answer drafted. */
    of: number;
    figuresReadAt: string;
    /** The text as the model wrote it, so that a change shows. */
    wrote: string;
}
/** Null: the person's own. Undefined: what the saved report says of it. */
type From = Source | null | undefined;

/** What a person changed and has not saved, and the version they changed. */
export interface Edits {
    version: number;
    texts: Partial<Record<Key, string>>;
    from: Partial<Record<Key, From>>;
}

/** What stood in a field when a draft went into it. */
interface Before {
    text: string;
    from: From;
    /** The words, or the changes, of a person. */
    own: boolean;
    /** The answer that went in. */
    by: string;
}

/** The newest draft of a model, on the page. */
export interface HeldDraft {
    answerId: string;
    /** Each section's text: as it was written, and as the person left it when they took it out again. */
    texts: Partial<Record<Key, Source & { text: string }>>;
    before: Partial<Record<Key, Before>>;
    /** Whether some of it was saved: from then on the report tells what became of it. */
    saved: boolean;
}

export interface Work {
    edits: Edits | null;
    draft: HeldDraft | null;
}
export const NOTHING_YET: Work = { edits: null, draft: null };

const sectionOf = (report: Report, key: Key) => report.sections.find((s) => s.key === key);
const savedText = (report: Report, key: Key) => sectionOf(report, key)?.text ?? '';
const keysOf = (of: Partial<Record<Key, unknown>> | undefined) => Object.keys(of ?? {}) as Key[];
export const textOf = (report: Report, { edits }: Work, key: Key): string => edits?.texts[key] ?? savedText(report, key);

export interface TextMark {
    changed: boolean;
    /** The figures were read again since the text was drafted. */
    olderFigures: boolean;
}

/** That the text in a field is a model's, as it stands there now; null for a person's own. */
export function markOf(report: Report, work: Work, key: Key): TextMark | null {
    const text = textOf(report, work, key).trim();
    const from = work.edits?.from[key];
    if (text === '' || from === null) return null;
    if (from) return { changed: text !== from.wrote, olderFigures: from.figuresReadAt !== report.factsReadAt };
    const saved = sectionOf(report, key)?.drafted;
    if (!saved) return null;
    // Whoever changes it now does so over the figures of now.
    return text === savedText(report, key) ? { changed: saved.changed, olderFigures: saved.olderFigures } : { changed: true, olderFigures: false };
}

/** The draft's text for a section where it is not in the field. */
export const offeredText = ({ draft }: Work, key: Key): string | null => (draft && draft.before[key]?.by !== draft.answerId ? (draft.texts[key]?.text ?? null) : null);
/** Whether a draft stands over a person's words. */
export const hidesOwnText = ({ draft }: Work, key: Key): boolean => draft?.before[key]?.own ?? false;

function put(report: Report, work: Work, key: Key, text: string, from: From): Work {
    const { version, texts, from: sources } = work.edits ?? { version: report.version, texts: {}, from: {} };
    return { ...work, edits: { version, texts: { ...texts, [key]: text }, from: { ...sources, [key]: from } } };
}

function without(draft: HeldDraft, key: Key): HeldDraft {
    const { [key]: _gone, ...before } = draft.before;
    return { ...draft, before };
}

/** A person types. Emptying a field that held a model's text makes it theirs, and the draft is offered again. */
export function write(report: Report, work: Work, key: Key, text: string): Work {
    if (text.trim() !== '' || !markOf(report, work, key)) return put(report, work, key, text, work.edits?.from[key]);
    return put(report, { ...work, draft: work.draft && without(work.draft, key) }, key, text, null);
}

/** Put the draft's text for a section into its field, whatever stands there, and keep what stood there. */
export function withDraftFor(report: Report, work: Work, key: Key): Work {
    const { draft, edits } = work;
    const drafted = draft?.texts[key];
    if (!draft || !drafted) return work;
    const { text, ...source } = drafted;
    const here = textOf(report, work, key);
    const mark = markOf(report, work, key);
    const before: Before = { text: here, from: mark ? edits?.from[key] : null, own: here.trim() !== '' && (mark === null || mark.changed), by: draft.answerId };
    return put(report, { ...work, draft: { ...draft, before: { ...draft.before, [key]: before } } }, key, text, source);
}

/** A new draft arrives: into every field that holds no person's words. */
export function takeIn(report: Report, work: Work, { answerId, figuresReadAt, texts }: StatusReportTextDraft): Work {
    const earlier = work.draft?.before ?? {};
    const held = Object.fromEntries(texts.map(({ key, text }) => [key, { answerId, figuresReadAt, of: texts.length, wrote: text, text }]));
    const start: Work = { ...work, draft: { answerId, texts: held, before: earlier, saved: false } };
    return texts.reduce((so, { key }) => {
        const mark = markOf(report, work, key);
        const free = textOf(report, work, key).trim() === '' || (mark !== null && !mark.changed);
        if (!free) return so;
        const next = withDraftFor(report, so, key);
        // Under an earlier draft may stand a person's words: those are what comes back.
        const was = earlier[key];
        return was ? { ...next, draft: { ...next.draft!, before: { ...next.draft!.before, [key]: { ...was, by: answerId } } } } : next;
    }, start);
}

/** Take the draft out of one section: what stood there before is back, and the drafted text waits below it with whatever the person changed in it. */
export function putBack(report: Report, work: Work, key: Key): Work {
    const { draft } = work;
    const was = draft?.before[key];
    if (!draft || !was) return work;
    const drafted = draft.texts[key];
    const text = textOf(report, work, key);
    const kept = drafted ? { ...draft, texts: { ...draft.texts, [key]: { ...drafted, text: text.trim() === '' ? drafted.wrote : text } } } : draft;
    return put(report, { ...work, draft: without(kept, key) }, key, was.text, was.from);
}

/** Take the whole draft back, but for the sections the person changed: those are said, and stay. */
export function takeBack(report: Report, work: Work): { work: Work; kept: Key[] } {
    const kept = keysOf(work.draft?.before).filter((key) => markOf(report, work, key)?.changed);
    const back = keysOf(work.draft?.before).filter((key) => !kept.includes(key)).reduce((so, key) => putBack(report, so, key), work);
    return { work: { ...back, draft: null }, kept };
}

/** Whether a text of this answer stands in a field, not saved yet. */
export const inUse = ({ edits }: Work, answerId: string): boolean => Object.values(edits?.from ?? {}).some((from) => from?.answerId === answerId);

export interface SavedSection {
    key: Key;
    text: string | null;
    drafted?: StatusReportDraftedFrom | null;
}

/** What there is to save: the texts that differ from the saved ones, each with where it comes from when that is not what the report says. */
export function toSave(report: Report, { edits }: Work): SavedSection[] {
    return report.sections.flatMap(({ key }): SavedSection[] => {
        const text = edits?.texts[key]?.trim();
        if (text === undefined || text === savedText(report, key)) return [];
        const from = edits?.from[key];
        if (text === '') return [{ key, text: null }];
        if (from === undefined || (from === null && !sectionOf(report, key)?.drafted)) return [{ key, text }];
        return [{ key, text, drafted: from && { answerId: from.answerId, of: from.of, changed: text !== from.wrote, figuresReadAt: from.figuresReadAt } }];
    });
}

/** After a save: nothing is changed, and the draft stays at hand. */
export const saved = (work: Work): Work => ({ edits: null, draft: work.draft && { ...work.draft, saved: work.draft.saved || inUse(work, work.draft.answerId) } });

/** Somebody else's version instead of one's own: the draft is in no field any more, and is offered again. */
export const theirs = ({ draft }: Work): Work => ({ edits: null, draft: draft && { ...draft, before: {} } });
