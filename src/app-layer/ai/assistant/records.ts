/**
 * The records an answer names (Islestone module 6.4b).
 *
 * The model's words link nothing by themselves. A record can be linked only
 * when a tool returned it in this turn, which it did as the person who asked,
 * and only by the key that tool gave: a key the model made up, or remembers
 * from an earlier turn, stays text. A page whose text was read (6.4e) is linked
 * without being named, since what was said rests on it. What goes to the
 * browser is a kind, an id and a key, never a title; the module's own card
 * reads the rest as the person, at that moment.
 *
 * Client-safe: the sheet finds the keys in the answer's text with the same
 * scanner the server chose the records with, so it can link no other word.
 */
import type { ModuleAnswerRecord, ModuleAnswerView, ModuleSeenRecord, ModuleShownList } from '@/lib/modules/assistant-types';
import type { GrantedModuleId } from '@/lib/modules/gate';

/** What one module's read tools returned in a turn (`module-reads.ts`). */
export interface ModuleReads {
    readonly module: GrantedModuleId;
    readonly seen: readonly ModuleSeenRecord[];
    /** The page of the last list read, where one shows exactly that list. */
    readonly list: string | null;
    /** The list the person asked for and was shown (7.3), if this turn showed one. */
    readonly shown?: ModuleShownList;
    /** The pages where the figures this turn read can be seen (6.4e), each once. */
    readonly views: readonly ModuleAnswerView[];
}

/** One module's records of an answer, as the browser gets them. */
export interface AnswerRecords {
    readonly module: GrantedModuleId;
    /** In the order the answer names them. */
    readonly items: readonly ModuleAnswerRecord[];
    /** A path after `/t/<slug>`: the module's page with the filters of the list this turn read. */
    readonly list?: string;
    /** The list the person asked for (7.3), which the module's card draws. `list` is then its page, for a sheet that does not know the card. */
    readonly shown?: ModuleShownList;
    /** Where the figures this turn read can be seen. None from a server that does not know them. */
    readonly views?: readonly ModuleAnswerView[];
}

/** The most records of one answer, of every module together. */
export const MAX_ANSWER_RECORDS = 20;

/** A shorter name is found in any sentence: a project called "A". */
const MIN_NAME = 3;

const escaped = (word: string): string => word.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * Where `text` holds one of `words`, whole: `ENG-1` is not in `ENG-12`, nor
 * `ENG` in `ENG-12`. Where two begin at one place the longer counts.
 */
export function wordsIn(text: string, words: Iterable<string>): { readonly at: number; readonly word: string }[] {
    const present = [...new Set(words)].filter((w) => w !== '' && text.includes(w)).sort((a, b) => b.length - a.length);
    if (present.length === 0) return [];
    const scan = new RegExp(`(?<![\\p{L}\\p{N}-])(?:${present.map(escaped).join('|')})(?![\\p{L}\\p{N}]|-\\p{N})`, 'gu');
    return [...text.matchAll(scan)].map((m) => ({ at: m.index, word: m[0] }));
}

/** The records of `reads` that `answer` names, then those it was read from, by module; a module with no record, list or view is left out. */
export function recordsNamedIn(answer: string, reads: readonly ModuleReads[]): AnswerRecords[] {
    const byWord = new Map<string, { read: ModuleReads; record: ModuleSeenRecord }[]>();
    for (const read of reads) {
        for (const record of read.seen) {
            const names = record.name !== undefined && record.name.trim().length >= MIN_NAME ? [record.name.trim()] : [];
            for (const word of [record.ref, ...names]) byWord.set(word, [...(byWord.get(word) ?? []), { read, record }]);
        }
    }
    const named = new Set<ModuleSeenRecord>();
    const items = new Map<ModuleReads, ModuleAnswerRecord[]>(reads.map((read) => [read, []]));
    // Kept room for, however many the answer names.
    const rested = reads.flatMap((read) => read.seen.filter((record) => record.read));
    const link = (read: ModuleReads, record: ModuleSeenRecord): void => {
        if (named.has(record)) return;
        const waiting = record.read ? 0 : rested.filter((r) => !named.has(r)).length;
        if (named.size + waiting >= MAX_ANSWER_RECORDS) return;
        named.add(record);
        items.get(read)!.push({ kind: record.kind, id: record.id, ref: record.ref });
    };
    for (const { word } of wordsIn(answer, byWord.keys())) {
        for (const { read, record } of byWord.get(word)!) link(read, record);
    }
    for (const read of reads) {
        for (const record of read.seen) if (record.read) link(read, record);
    }
    return reads
        .map((read) => {
            // A link says what kind of page it opens. Of two alike nothing here tells which is which, so neither is one.
            const list = read.shown?.path ?? read.list;
            const views = read.views.filter((v) => v.path !== list && read.views.filter((other) => other.key === v.key).length === 1);
            return { module: read.module, items: items.get(read)!, ...(list === null ? {} : { list }), ...(read.shown === undefined ? {} : { shown: read.shown }), ...(views.length === 0 ? {} : { views }) };
        })
        .filter((r) => r.items.length > 0 || r.list !== undefined || r.views !== undefined);
}
