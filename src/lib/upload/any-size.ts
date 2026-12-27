/**
 * Sending a file of any size from a page: the small half, which every page
 * loads.
 *
 * A file one request can carry goes the way it always did. A larger one goes in
 * pieces: `sendInPieces` loads the sender (`upload-queue`), which starts the
 * upload and then works on its own, whatever page is open. Its progress is in
 * the uploads panel, which `UploadsHost` opens in the shell. A page that shows
 * what a file becomes listens with `onUploadSaved`.
 *
 * It holds no upload itself, so a page that never sends a large file loads none
 * of the code that does.
 */
import { MAX_UPLOAD_FILE_BYTES } from '@/lib/upload-size';
import type { StoredUploadPurpose, StoredUploadResultKind } from './stored-upload';

/** Whether a file is too large for one request and is sent in pieces. */
export function goesInPieces(file: { size: number }): boolean {
    return file.size > MAX_UPLOAD_FILE_BYTES;
}

/**
 * Whether a page may load a file by itself to show it. A larger one is opened
 * by the person: a preview would fetch gigabytes nobody asked for. A size that
 * is not known is one from before sizes were unlimited.
 */
export function mayPreview(sizeBytes: number | null | undefined): boolean {
    return (sizeBytes ?? 0) <= MAX_UPLOAD_FILE_BYTES;
}

/** What a file sent in pieces is for. */
export interface PiecesFor {
    readonly purpose: StoredUploadPurpose;
    readonly targetId?: string;
    /** What the person wrote beside the file, in the shape the purpose takes. */
    readonly details?: Readonly<Record<string, unknown>>;
}

let notLoadedWords = '';

/** What to say when the sender does not load, in the page's language. The frame knows it. */
export function setNotLoadedWords(words: string): void {
    notLoadedWords = words;
}

/**
 * Load the sender. It fails on a lost line, and in a tab left open over a
 * release, whose files the server no longer has. The loader's own error is not
 * for a person.
 */
function loadSender(): Promise<typeof import('./upload-queue')> {
    return import('./upload-queue').catch(() => { throw new Error(notLoadedWords); });
}

/**
 * Start sending `file` and answer once the server has accepted it. Refused,
 * it throws an `Error` whose message is for the person, or empty.
 * @param uploadsPath the uploads routes of this door, `/api/t/<slug>/uploads`
 */
export async function sendInPieces(uploadsPath: string, file: File, what: PiecesFor): Promise<void> {
    const { beginUpload } = await loadSender();
    await beginUpload(uploadsPath, file, what);
}

/** Bring the person's unfinished uploads into sight, from wherever they began them. */
export async function showUnfinished(): Promise<void> {
    const { offerEveryDoor } = await loadSender();
    await offerEveryDoor();
}

/** A file that has become its record. */
export interface SavedUpload {
    readonly purpose: string;
    readonly targetId: string | null;
    readonly recordId: string;
    readonly kind: StoredUploadResultKind;
}

const savedListeners = new Set<(upload: SavedUpload) => void>();

export function onUploadSaved(listener: (upload: SavedUpload) => void): () => void {
    savedListeners.add(listener);
    return () => void savedListeners.delete(listener);
}

export function announceSaved(upload: SavedUpload): void {
    for (const listener of [...savedListeners]) listener(upload);
}

// ─── Which doors this frame has ─────────────────────────────────────

let doors: readonly string[] = [];

/** The uploads routes of the frame the person is in. The limit on unfinished uploads counts every one of them. */
export const uploadDoors = (): readonly string[] => doors;

export function setUploadDoors(paths: readonly string[]): void {
    doors = paths;
}

// ─── Whether the panel is wanted ────────────────────────────────────

let wanted = false;
const wantedListeners = new Set<() => void>();

export const panelWanted = (): boolean => wanted;

export function subscribePanelWanted(listener: () => void): () => void {
    wantedListeners.add(listener);
    return () => void wantedListeners.delete(listener);
}

export function setPanelWanted(next: boolean): void {
    if (wanted === next) return;
    wanted = next;
    for (const listener of [...wantedListeners]) listener();
}

// ─── What this browser began and has not seen the end of ────────────

const rememberedKey = (uploadsPath: string) => `inflect:uploads:${uploadsPath}`;

/**
 * The uploads begun here whose end the person has not seen, so a page that was
 * closed offers them again and a page with none asks the server nothing.
 */
export function rememberedUploads(uploadsPath: string): string[] {
    try {
        const ids: unknown = JSON.parse(window.localStorage.getItem(rememberedKey(uploadsPath)) ?? '[]');
        return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

/** Remember these too. Other tabs keep theirs in the same list. */
export function rememberUploads(uploadsPath: string, ids: readonly string[]): void {
    writeRemembered(uploadsPath, [...new Set([...rememberedUploads(uploadsPath), ...ids])]);
}

/** Forget these, whose end was seen, and no others. */
export function forgetUploads(uploadsPath: string, ids: readonly string[]): void {
    writeRemembered(uploadsPath, rememberedUploads(uploadsPath).filter((id) => !ids.includes(id)));
}

function writeRemembered(uploadsPath: string, ids: readonly string[]): void {
    try {
        if (ids.length > 0) window.localStorage.setItem(rememberedKey(uploadsPath), JSON.stringify(ids));
        else window.localStorage.removeItem(rememberedKey(uploadsPath));
    } catch {
        // No storage (a private window): the upload works, and is not offered again.
    }
}
