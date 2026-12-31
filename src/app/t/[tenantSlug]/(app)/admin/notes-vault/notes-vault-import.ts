/**
 * What the notes vault page decides before anything is sent: which files of a
 * ZIP are notes, which folders were ticked, and what an import is told. Pure, so
 * each rule is tested without a browser.
 */
import { NOTES_VAULT_MAX_FOLDERS, normaliseNotePath } from '@/lib/knowledge/notes-vault';

/** `""` is the main folder of the vault. */
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Files the page leaves out before a folder is chosen. */
export interface LeftOutFiles {
    /** Not a `.md` file: a picture, a PDF. */
    readonly notNotes: number;
    /** In a hidden folder, such as `.obsidian` or `.trash`. */
    readonly hidden: number;
    /** Their names as the ZIP writes them. */
    readonly badNames: readonly string[];
    /** Another note has the same name once both are written one way. */
    readonly sameName: readonly string[];
}

/** The most folders a ZIP may keep notes in. A few files can name hundreds of thousands. */
export const ZIP_MAX_FOLDERS = 5_000;

const isHidden = (name: string): boolean => name.startsWith('__MACOSX/') || name.split('/').some((part) => part.startsWith('.') && part !== '..');

const isNote = (name: string): boolean => !isHidden(name) && /\.md$/i.test(name);

/** Whether the notes of a ZIP lie in more folders than the page shows, counting the folders around them. */
export function inTooManyFolders(names: readonly string[]): boolean {
    const folders = new Set<string>();
    for (const name of names) {
        if (!isNote(name)) continue;
        for (let folder = folderOf(name); folder !== '' && !folders.has(folder); folder = folderOf(folder)) {
            if (folders.size === ZIP_MAX_FOLDERS) return true;
            folders.add(folder);
        }
    }
    return false;
}

/**
 * The one folder that holds everything else in the ZIP, or null. With
 * `.obsidian` in it, it is the vault itself. Otherwise nobody can tell from the
 * ZIP whether the folder belongs to the notes, so the page asks.
 */
export function outerFolder(names: readonly string[]): { readonly name: string; readonly isVault: boolean } | null {
    if (names.some((name) => name.startsWith('.obsidian/'))) return null;
    const seen = names.filter((name) => !name.startsWith('__MACOSX/') && !name.startsWith('.'));
    const first = seen[0]?.split('/')[0];
    if (first === undefined || !seen.every((name) => name.startsWith(`${first}/`))) return null;
    return { name: first, isVault: names.some((name) => name.startsWith(`${first}/.obsidian/`)) };
}

/** The notes of a ZIP, each under the path the vault keeps, and what was left out. */
export function notesIn<T extends { readonly name: string }>(
    files: readonly T[],
    withoutFolder: string | null,
): { readonly notes: { readonly path: string; readonly file: T }[]; readonly leftOut: LeftOutFiles } {
    const notes = new Map<string, T>();
    const leftOut = { notNotes: 0, hidden: 0, badNames: [] as string[], sameName: [] as string[] };
    const outer = withoutFolder === null ? '' : `${withoutFolder}/`;
    for (const file of files) {
        if (isHidden(file.name)) leftOut.hidden++;
        else if (!isNote(file.name)) leftOut.notNotes++;
        else {
            const path = normaliseNotePath(file.name.startsWith(outer) ? file.name.slice(outer.length) : file.name);
            if (path === null) leftOut.badNames.push(file.name);
            else if (notes.has(path)) leftOut.sameName.push(file.name);
            else notes.set(path, file);
        }
    }
    return { notes: [...notes].map(([path, file]) => ({ path, file })), leftOut };
}

// ─── Folders ─────────────────────────────────────────────────────────

export interface Folder {
    readonly path: string;
    readonly name: string;
    /** Notes in the folder itself. */
    readonly own: number;
    /** With the notes in its subfolders. */
    readonly all: number;
    readonly folders: readonly Folder[];
}

/** The main folder, with every other folder under it. */
export function folderTree(paths: readonly string[]): Folder {
    const own = new Map<string, number>();
    const under = new Map<string, Set<string>>();
    for (const path of paths) {
        const folder = folderOf(path);
        own.set(folder, (own.get(folder) ?? 0) + 1);
        for (let child = folder; child !== ''; child = folderOf(child)) {
            const siblings = under.get(folderOf(child)) ?? new Set<string>();
            // Then the folders above it are known too.
            if (siblings.has(child)) break;
            under.set(folderOf(child), siblings.add(child));
        }
    }
    const build = (path: string): Folder => {
        const folders = [...(under.get(path) ?? [])].sort((a, b) => a.localeCompare(b)).map(build);
        const inIt = own.get(path) ?? 0;
        return { path, name: path.slice(path.lastIndexOf('/') + 1), own: inIt, all: folders.reduce((n, f) => n + f.all, inIt), folders };
    };
    return build('');
}

/**
 * The ticked folders that hold notes themselves. So a folder whose subfolder
 * was unticked is told apart from one that is ticked whole.
 */
export type Ticked = ReadonlySet<string>;

function holding(folder: Folder): string[] {
    return [...(folder.own > 0 ? [folder.path] : []), ...folder.folders.flatMap(holding)];
}

export function tickOf(folder: Folder, ticked: Ticked): boolean | 'indeterminate' {
    const paths = holding(folder);
    const count = paths.filter((path) => ticked.has(path)).length;
    return count === 0 ? false : count === paths.length ? true : 'indeterminate';
}

/** Ticks the folder with its subfolders, or unticks all of them. */
export function tick(folder: Folder, ticked: Ticked, on: boolean): Ticked {
    const next = new Set(ticked);
    for (const path of holding(folder)) {
        if (on) next.add(path);
        else next.delete(path);
    }
    return next;
}

/** The ticked folders after the outer folder was taken off every path, or put back. */
export function retick(ticked: Ticked, outerName: string, takenOff: boolean): Ticked {
    // Ticked paths are in the vault's one spelling. A Mac writes `й` as two characters.
    const outer = outerName.normalize('NFC');
    return new Set(
        [...ticked].map((path) => {
            if (!takenOff) return path === '' ? outer : `${outer}/${path}`;
            return path === outer ? '' : path.slice(outer.length + 1);
        }),
    );
}

/**
 * The folders an import names: the highest ticked ones. The server takes a named
 * folder with everything in it, so a subfolder that was unticked is held back
 * here, by sending none of its notes.
 */
export function foldersToName(main: Folder, ticked: Ticked): string[] {
    const under = (folder: Folder): string[] =>
        ticked.has(folder.path) || tickOf(folder, ticked) === true ? [folder.path] : folder.folders.flatMap(under);
    return [...(ticked.has('') ? [''] : []), ...main.folders.flatMap(under)];
}

/** A folder that is sent, and the folders inside it that are not. */
export interface SentFolder {
    readonly path: string;
    readonly without: readonly string[];
}

/** What was ticked, as the person reads it before sending. A ticked folder inside an unticked one is told on its own. */
export function sentFolders(main: Folder, ticked: Ticked): SentFolder[] {
    const sent: { path: string; without: string[] }[] = ticked.has('') ? [{ path: '', without: [] }] : [];
    const tell = (folder: Folder, inside: { path: string; without: string[] } | null): void => {
        const state = tickOf(folder, ticked);
        let around = inside;
        if (state === true || ticked.has(folder.path)) {
            if (around === null) sent.push((around = { path: folder.path, without: [] }));
        } else if (state === false || folder.own > 0) {
            around?.without.push(folder.path);
            around = null;
        }
        if (state === 'indeterminate') for (const child of folder.folders) tell(child, around);
    };
    for (const folder of main.folders) tell(folder, null);
    return sent;
}

export const tooManyFolders = (folders: readonly string[]): boolean => folders.length > NOTES_VAULT_MAX_FOLDERS;

/** The folders with the most, for somebody who has to untick some. */
export function largestFolders(notes: readonly { readonly path: string; readonly bytes: number }[], by: 'count' | 'bytes', most = 5) {
    const folders = new Map<string, { path: string; count: number; bytes: number }>();
    for (const note of notes) {
        const path = folderOf(note.path);
        const folder = folders.get(path) ?? { path, count: 0, bytes: 0 };
        folders.set(path, { path, count: folder.count + 1, bytes: folder.bytes + note.bytes });
    }
    return [...folders.values()].sort((a, b) => b[by] - a[by]).slice(0, most);
}
