/** The parts the notes vault's screens share: the view as it arrives, the words for each code, and how a request is sent. */
import type { NotesNotSearchable, NotesVaultView } from '@/app-layer/usecases/notes-vault';
import { noteUnauthorized } from '@/lib/auth/session-expiry';
import type { NoteRefusal } from '@/lib/knowledge/notes-vault';

import type { UnreadableNote, ZipProblem } from './read-notes-zip';
import type { Answer, Sender } from './send-notes';

type AsJson<T> = T extends Date ? string : T extends object ? { [K in keyof T]: AsJson<T[K]> } : T;
/** The view with its dates as text. */
export type VaultView = AsJson<NotesVaultView>;

export const NOT_SEARCHABLE_KEY = {
    SEARCH_NOT_SET_UP: 'notesVault.closed.notSetUp',
    SEARCH_NOT_MEASURED: 'notesVault.closed.searchNotTested',
    NOTES_NOT_MEASURED: 'notesVault.closed.notesNotTested',
} as const satisfies Record<NotesNotSearchable, string>;

export type LeftOutReason = NoteRefusal | UnreadableNote;

export const LEFT_OUT_KEY = {
    NOT_MARKDOWN: 'notesVault.reason.notMarkdown',
    PATH_NOT_ALLOWED: 'notesVault.reason.badName',
    OUTSIDE_FOLDERS: 'notesVault.reason.outsideFolders',
    TOO_LARGE: 'notesVault.reason.tooLarge',
    EMPTY: 'notesVault.reason.empty',
    LOOKS_LIKE_ATTACK: 'notesVault.reason.instruction',
    LOOKS_LIKE_SECRET: 'notesVault.reason.secret', // pragma: allowlist secret
    VAULT_FULL: 'notesVault.reason.vaultFull',
    NOT_UTF8: 'notesVault.reason.notUtf8',
    DAMAGED: 'notesVault.reason.damaged',
} as const satisfies Record<LeftOutReason, string>;

export const ZIP_PROBLEM_KEY = {
    TOO_LARGE: 'notesVault.zip.tooLarge',
    TOO_MANY_FILES: 'notesVault.zip.tooManyFiles',
    TOO_MANY_FOLDERS: 'notesVault.zip.tooManyFolders',
    ENCRYPTED: 'notesVault.zip.encrypted',
    DAMAGED: 'notesVault.zip.damaged',
    NO_NOTES: 'notesVault.zip.withoutNotes',
    GONE: 'notesVault.zip.gone',
} as const satisfies Record<ZipProblem | 'TOO_MANY_FOLDERS' | 'NO_NOTES' | 'GONE', string>;

/** `apiUrl` is `useTenantApiUrl()`. */
export function browserSender(apiUrl: (path: string) => string): Sender {
    return {
        post: async (path, body, signal): Promise<Answer | null> => {
            try {
                const res = await fetch(apiUrl(`/admin/notes-vault${path}`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal,
                });
                noteUnauthorized(res.status, res.url);
                return { status: res.status, body: await res.json().catch(() => null) };
            } catch {
                return null;
            }
        },
        wait: (ms, signal) =>
            new Promise((resolve) => {
                const timer = setTimeout(resolve, ms);
                signal.addEventListener('abort', () => {
                    clearTimeout(timer);
                    resolve();
                });
            }),
    };
}
