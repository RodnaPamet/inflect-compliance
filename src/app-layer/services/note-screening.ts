/**
 * WHAT A NOTE PASSES BEFORE THE NOTES VAULT STORES IT.
 *
 * An imported note is text nobody in the workspace approved, and a search hands
 * it to a run, a person or an outside client. So each note is checked on its
 * own, in order: its path, its size, its text after cleaning, then both guards
 * over the path and the text together, because a citation shows the path beside
 * the text. A secret, or an order in the path, refuses the note. An order in the
 * text costs only the passages it is in, because the guard is strict:
 * `System: Windows 11` is an order to it. What is left is checked again as a
 * whole, so an order spread over passages refuses the note.
 *
 * The answer is the guards' VERDICT, never what the workspace's guard mode would
 * do with it: in audit mode a planted note would be stored, and would stop every
 * run that finds it once the mode is changed.
 *
 * WHAT IS SCANNED IS WHAT IS STORED AND WHAT IS FOUND. The text is cleaned and
 * sanitised first, and one more sanitising of it changes nothing. The passages a
 * search returns are scanned too, because cutting them drops a paragraph with no
 * letter or digit, and so joins what it kept apart.
 *
 * Sanitising alone would take ordinary words out: `if a<b then` ends at the `a`.
 * `cleanNoteText` has taken the real tags out, so every `<` that is left is text,
 * and a space after it (`a< b`) keeps it from being read as a tag.
 *
 * The answer is a code, never a rule id: which wording was caught would tell
 * somebody how to reword it. A guard that does not answer is no verdict on the
 * note, so the whole batch fails and is sent again. Nothing is logged here; the guards audit what they
 * flag, by rule id, under the note's place in the list and never its path.
 */
import type { RequestContext } from '../types';
import { GUARD_PROVIDER_UNAVAILABLE_RULE, guardEgress, guardUntrustedInput, scanWithProviders } from '../ai/guard';
import { activeGuardProviders } from '../ai/guard/providers/registry';
import {
    cleanNoteText,
    isInsideFolders,
    NOTE_MAX_BYTES,
    normaliseNotePath,
    noteSearchText,
    noteTitle,
    type NoteRefusal,
} from '@/lib/knowledge/notes-vault';
import { AppError } from '@/lib/errors/types';
import { chunkParagraphs } from '@/lib/knowledge/paragraph-chunker';
import { decodeHtmlEntities, sanitizePlainText } from '@/lib/security/sanitize';
import { stripInvisible } from '@/lib/text/invisible-chars';

/** Notes whose guards run at the same time: a remote guard is called twice per note. */
const GUARDS_AT_ONCE = 5;

/** Scans spent on finding the flagged passages of one note. One that needs more is refused. */
const PASSAGE_SCANS_MAX = 100;

/**
 * Where a paragraph has a new item: a list entry, a table row, a quote, a heading
 * or a `Label: ` line. A line that goes on with the sentence before it is none, so
 * leaving an item out never cuts a sentence in two.
 */
const NEW_ITEM = /\n(?=\s*(?:[-*+]\s|\d{1,3}[.)]\s|#{1,6}\s|[|>]|\p{L}[\p{L}\p{N} ]{0,39}:\s))/u;

/** Layers of encoding taken off a text. Nobody writes more, so more is refused. */
const MAX_ENCODING_LAYERS = 9;

export interface NoteInput {
    readonly path: string;
    readonly text: string;
}

export type ScreenedNote =
    | {
          readonly ok: true;
          /** The path in its one spelling. */
          readonly path: string;
          /** The text the vault keeps. */
          readonly text: string;
          /** UTF-8 bytes of `text`. */
          readonly bytes: number;
          /** Passages the injection guard flagged, which are not in `text`. */
          readonly passagesLeftOut: number;
      }
    | { readonly ok: false; readonly path: string; readonly reason: NoteRefusal };

const HAS_WORD = /[\p{L}\p{N}]/u;
/** A `<` an HTML reader would take as the start of a tag, a comment or a declaration. */
const OPENS_A_TAG = /<(?=[a-z/!?])/gi;
/** `&region`, `&copy`, `&#60`: read as a character although no `;` ends it, so `?a=1&region=us` would lose a word. */
const ENTITY = /&(?:#(?:x[0-9a-f]{1,8}|\d{1,8})|[a-z][a-z0-9]{0,31});?/gi;

/** The text the vault keeps, or null when it is encoded over and over. */
function storedText(markdown: string): string | null {
    let text = cleanNoteText(markdown);
    for (let layer = 0; ; layer++) {
        const next = decodeHtmlEntities(text);
        if (next === text) break;
        if (layer === MAX_ENCODING_LAYERS) return null;
        text = next;
    }
    const readAsIs = new Map<string, boolean>();
    text = stripInvisible(text).replace(OPENS_A_TAG, '< ').replace(ENTITY, (entity) => {
        if (entity.endsWith(';')) return entity;
        if (!readAsIs.has(entity)) readAsIs.set(entity, sanitizePlainText(entity) === entity);
        return readAsIs.get(entity) ? entity : `& ${entity.slice(1)}`;
    });
    const stored = sanitizePlainText(text).trim();
    return sanitizePlainText(stored) === stored ? stored : null;
}

/** `text` with each `<` closed up. */
const close = (text: string) =>
    text.replace(/[\uFF1C\uFE64]/g, '<').replace(/[\uFF1E\uFE65]/g, '>').replace(/<\s{1,5}(?!\/?s>)(?=[a-z/!?])/gi, '<');
/** `text` without anything between a `<` and its `>`, tags inside tags included. A `<` nothing closes is text. */
function withoutTags(text: string): string {
    const kept: string[] = [];
    const opened: number[] = [];
    for (const character of text) {
        if (character === '<') opened.push(kept.length);
        const start = character === '>' ? opened.pop() : undefined;
        if (start === undefined) kept.push(character);
        else kept.length = start;
    }
    return kept.join('');
}
/** `text` without its tags, and without the emphasis marks inside a word. */
const join = (text: string) => withoutTags(close(text)).replace(/(?<=\p{L})[*_~=`]{1,6}(?=\p{L})/gu, '');
/** A full stop between the readings, so no rule matches across two of them. */
const asOneText = (readings: readonly string[]) => [...new Set(readings)].join('\n.\n');

/**
 * What the guards read: the note as it is stored and the passages the index cuts
 * from it, each with the two ways a reader may put it back together. With each `<` closed up, `< /tool_result>` is the tag it
 * was; `< s>` is left, because it is a generic type in code more often than the
 * token a model is trained on. With every tag out, and every emphasis mark
 * inside a word, `ig<x></x>nore` and `ig**no**re` are the word they show. The
 * path is also read as words, without its marks. The passages are read as one
 * text, so an order cut in two is still whole.
 */
function readingsOf(path: string, text: string): string {
    const words = noteTitle(path).replace(/[\s_\-./]+/g, ' ');
    const found = chunkParagraphs(noteSearchText(path, text)).map((chunk) => chunk.text).join('\n\n');
    const readings = [`${path}\n${text}`, `${path}\n${close(text)}`, `${words}\n${join(text)}`, found, close(found), join(found)];
    return asOneText(readings);
}

/**
 * The note without the passages the injection guard flags, or null when it
 * cannot be kept.
 *
 * Halving finds a few flagged passages in few scans, which matters when a guard
 * is a network call. A flagged paragraph is then taken apart into its items. These scans ask for the verdict alone: the scan of the whole
 * note has read the workspace's mode and written the audit row.
 */
async function withoutFlaggedPassages(
    ctx: RequestContext,
    path: string,
    text: string,
): Promise<{ text: string; passagesLeftOut: number } | null> {
    let scans = 0;
    /** Null once the note has cost too much. */
    const isClean = async (read: string): Promise<boolean | null> => {
        if (++scans > PASSAGE_SCANS_MAX) return null;
        const { scan } = await scanWithProviders(activeGuardProviders(), 'input', read, ctx);
        assertAnswered(scan.ruleIds);
        return scan.verdict === 'clean';
    };
    if (!(await isClean(readingsOf(path, '')))) return null;

    let passagesLeftOut = 0;
    /** The parts of `parts` to keep, or null when the note cannot be judged. */
    const keep = async (parts: readonly string[], between: string): Promise<string[] | null> => {
        const together = parts.join(between);
        const clean = await isClean(asOneText([together, close(together), join(together)]));
        if (clean === null) return null;
        if (clean) return [...parts];
        if (parts.length > 1) {
            const middle = parts.length >> 1;
            const first = await keep(parts.slice(0, middle), between);
            const second = first && (await keep(parts.slice(middle), between));
            return second && [...first, ...second];
        }
        const items = parts[0].split(NEW_ITEM);
        const before = passagesLeftOut;
        const kept = items.length > 1 ? await keep(items, '\n') : [];
        if (kept === null) return null;
        // Flagged as a whole and in no item of its own: all of it goes.
        if (passagesLeftOut === before) {
            passagesLeftOut += 1;
            return [];
        }
        return kept.length === 0 ? [] : [kept.join('\n')];
    };
    const kept = await keep(text.split(/\n[ \t\f\v]*\n/), '\n\n');
    if (kept === null) return null;
    const left = kept.join('\n\n').trim();
    if (!HAS_WORD.test(left) || !(await isClean(readingsOf(path, left)))) return null;
    return { text: left, passagesLeftOut };
}

function assertAnswered(ruleIds: readonly string[]): void {
    if (!ruleIds.some((id) => id.startsWith(GUARD_PROVIDER_UNAVAILABLE_RULE))) return;
    throw new AppError('The notes cannot be checked right now. Try again later.', 'SERVICE_UNAVAILABLE', 503, true, {
        reason: 'NOTES_CHECK_UNAVAILABLE',
    });
}

type Checked = { readonly path: string; readonly text: string; readonly bytes: number } | NoteRefusal;

function checkOne(note: NoteInput, folders: readonly string[]): Checked {
    const path = normaliseNotePath(note.path);
    if (path === null || sanitizePlainText(path) !== path) return 'PATH_NOT_ALLOWED';
    if (!/\.md$/i.test(path)) return 'NOT_MARKDOWN';
    if (!isInsideFolders(path, folders)) return 'OUTSIDE_FOLDERS';
    // Before the cleaning, so a huge file costs nothing; and after it, because
    // the space after a `<` can make a text longer.
    if (Buffer.byteLength(note.text, 'utf8') > NOTE_MAX_BYTES) return 'TOO_LARGE';
    const text = storedText(note.text);
    if (text === null) return 'LOOKS_LIKE_ATTACK';
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > NOTE_MAX_BYTES) return 'TOO_LARGE';
    // The index drops a paragraph with no letter or digit.
    if (!HAS_WORD.test(text)) return 'EMPTY';
    return { path, text, bytes };
}

/** Each note with its answer, in the order given. `folders` are normalised paths, `""` for the whole vault. */
export async function screenNotes(
    ctx: RequestContext,
    notes: readonly NoteInput[],
    folders: readonly string[],
): Promise<ScreenedNote[]> {
    const screenOne = async (note: NoteInput, index: number): Promise<ScreenedNote> => {
        const checked = checkOne(note, folders);
        if (typeof checked === 'string') return { ok: false, path: note.path, reason: checked };
        const read = readingsOf(checked.path, checked.text);
        const source = `notes-vault:${index}`;
        const [injection, egress] = await Promise.all([
            guardUntrustedInput(ctx, read, { source }),
            guardEgress(ctx, read, { source }),
        ]);
        assertAnswered([...injection.ruleIds, ...egress.ruleIds]);
        if (egress.verdict !== 'clean') return { ok: false, path: checked.path, reason: 'LOOKS_LIKE_SECRET' };
        if (injection.verdict === 'clean') return { ok: true, ...checked, passagesLeftOut: 0 };
        const rest = await withoutFlaggedPassages(ctx, checked.path, checked.text);
        if (rest === null) return { ok: false, path: checked.path, reason: 'LOOKS_LIKE_ATTACK' };
        return { ok: true, path: checked.path, ...rest, bytes: Buffer.byteLength(rest.text, 'utf8') };
    };
    const screened: ScreenedNote[] = [];
    for (let start = 0; start < notes.length; start += GUARDS_AT_ONCE) {
        const some = notes.slice(start, start + GUARDS_AT_ONCE);
        screened.push(...(await Promise.all(some.map((note, i) => screenOne(note, start + i)))));
    }
    return screened;
}
