/**
 * The notes vault page, from the ZIP file to the result, over a small copy of
 * the server that remembers every request. What matters most is what is NOT in
 * those requests: nothing outside the ticked folders ever is.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { axe } from 'jest-axe';

jest.setTimeout(60_000);

let mockLocale = 'en';
jest.mock('next-intl', () => {
    const { createTranslator } = jest.requireActual('../../__mocks__/next-intl.js');
    const catalogs = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') };
    const cache = new Map<string, unknown>();
    return {
        useTranslations: (namespace: string) => {
            const key = `${mockLocale}:${namespace}`;
            if (!cache.has(key)) {
                cache.set(key, createTranslator({ locale: mockLocale, messages: catalogs[mockLocale as 'en' | 'bg'], namespace }));
            }
            return cache.get(key);
        },
        useLocale: () => mockLocale,
    };
});
jest.mock('next/navigation', () => ({
    useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
    usePathname: () => '/t/acme/admin/notes-vault',
    useSearchParams: () => new URLSearchParams(),
}));
const mockApiUrl = (path: string) => `/api/t/acme${path}`;
const mockHref = (path: string) => `/t/acme${path}`;
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => mockApiUrl,
    useTenantHref: () => mockHref,
    useTenantContext: () => ({ tenantSlug: 'acme' }),
}));
jest.mock('@/components/nav/BackAffordance', () => ({ BackAffordance: () => null }));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1280, height: 800, isMobile: false, isDesktop: true }),
}));

import { TooltipProvider } from '@/components/ui/tooltip';
import type { AddNotesBatchInput, NoteAnswer } from '@/app-layer/usecases/notes-vault';
import { NotesVaultClient } from '@/app/t/[tenantSlug]/(app)/admin/notes-vault/NotesVaultClient';
import { LEFT_OUT_KEY, type VaultView } from '@/app/t/[tenantSlug]/(app)/admin/notes-vault/notes-vault-ui';
import { NOTE_REFUSALS } from '@/lib/knowledge/notes-vault';
import { catalogValue } from '../helpers/catalog-translator';
import { makeZip, type ZipEntry } from '../helpers/make-zip';

type Vault = NonNullable<VaultView['vault']>;
const CHOICE = { folders: ['Work'], importedBy: { member: true, name: 'Mira Member' }, refused: 0 };
const HELD: Vault = {
    notes: 10,
    bytes: 2048,
    passagesLeftOut: 0,
    indexed: 10,
    lastImport: { finishedAt: '2026-12-20T10:00:00.000Z', choice: CHOICE },
    openImport: null,
};
const OPEN: NonNullable<Vault['openImport']> = {
    ...CHOICE,
    importId: 'left-open',
    startedAt: '2026-12-23T10:00:00.000Z',
    received: 25,
    expected: 60,
    stored: 25,
};
const searchable = (vault: Vault | null): VaultView => ({ search: { searchable: true }, vault });

type Reply = { status: number; body: unknown } | 'LOST' | 'HANGS';
interface Request {
    method: string;
    path: string;
    json: string;
}
let requests: Request[];
/** What the server answers instead of accepting, by path, in turn. */
let replies: Record<string, Reply[]>;
let answers: Record<string, NoteAnswer>;
let view: VaultView;
const posts = (path: string) => requests.filter((r) => r.method === 'POST' && r.path === path);
const refuse = (status: number, reason: string, details: object = {}, message = 'The server says no.') => ({
    status,
    body: { error: { code: 'CONFLICT', message, details: { reason, ...details } } },
});

function reply({ method, path, json }: Request): Reply {
    const next = replies[`${method} ${path}`]?.shift();
    if (next !== undefined) return next;
    if (method === 'GET') return { status: 200, body: view };
    if (method === 'DELETE') return { status: 200, body: { deleted: 10 } };
    if (path === '/import') return { status: 201, body: { importId: 'mine' } };
    if (path === '/import/cancel') return { status: 200, body: { deleted: 1 } };
    if (path === '/import/finish') {
        return { status: 200, body: { finishedAt: '2026-12-24T10:00:00.000Z', notes: 2, bytes: 10, passagesLeftOut: 0, refused: 0 } };
    }
    const batch = JSON.parse(json) as AddNotesBatchInput;
    return {
        status: 200,
        body: {
            notes: batch.notes.map((n) => answers[n.path] ?? { path: n.path, accepted: true, passagesLeftOut: 0 }),
            received: batch.sentBefore + batch.notes.length,
            expected: batch.sentBefore + batch.notes.length,
        },
    };
}

beforeEach(() => {
    mockLocale = 'en';
    requests = [];
    replies = {};
    answers = {};
    view = searchable(null);
    globalThis.DecompressionStream ??= jest.requireActual<typeof import('node:stream/web')>('node:stream/web').DecompressionStream as never;
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
        const request = { method: init.method ?? 'GET', path: url.replace('/api/t/acme/admin/notes-vault', ''), json: String(init.body ?? '') };
        requests.push(request);
        const answer = reply(request);
        if (answer === 'LOST') throw new TypeError('Failed to fetch');
        if (answer === 'HANGS') {
            return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
        }
        return { ok: answer.status < 400, status: answer.status, url, json: async () => answer.body };
    });
});
afterEach(() => {
    jest.useRealTimers();
});

function open(initial: VaultView = view) {
    return render(
        // Renders twice, as development does, so what a render uses up shows.
        <React.StrictMode>
            <SWRConfig value={{ provider: () => new Map() }}>
                <TooltipProvider delayDuration={0}>
                    <NotesVaultClient initial={initial} />
                </TooltipProvider>
            </SWRConfig>
        </React.StrictMode>,
    );
}

const VAULT_ZIP: ZipEntry[] = [
    { name: 'top-secret-name.md', text: 'main folder text' },
    { name: 'Work/plan.md', text: 'the plan' },
    { name: 'Work/Private/diary.md', text: 'private words' },
    { name: 'Work/Old/old.md', text: 'old text' },
    { name: 'Home/letter.md', text: 'letter text' },
    { name: 'Home/photo.png', text: 'x' },
    { name: '.obsidian/app.json', text: '{}' },
];
async function choose(entries: readonly ZipEntry[], name = 'Notes.zip') {
    // Node's own File: jsdom's cannot be read in slices.
    const { File: NodeFile } = jest.requireActual<typeof import('node:buffer')>('node:buffer');
    const input = document.getElementById('notes-vault-zip')!;
    await act(async () => {
        fireEvent.change(input, { target: { files: [new NodeFile([makeZip(entries)], name)] } });
    });
}
// Reading a large vault is real unzipping work, so on a busy machine a step can come later than waitFor's one second.
const step = (at: string) =>
    waitFor(() => expect(screen.getByTestId('notes-import')).toHaveAttribute('data-step', at), { timeout: 15_000 });
const tree = () => within(screen.getByTestId('notes-folder-tree'));
const box = (name: RegExp) => tree().getByRole('checkbox', { name });
const press = (name: RegExp | string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
async function toReview(entries = VAULT_ZIP, folders = [/^Work/]) {
    await choose(entries);
    await step('folders');
    for (const folder of folders) fireEvent.click(box(folder));
    await press('Check the notes');
    await step('review');
}
async function start() {
    fireEvent.click(document.getElementById('notes-agree')!);
    await press('Start the import');
}
async function confirmCancel() {
    await press('Cancel the import');
    const dialog = await screen.findByRole('dialog');
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel the import' })));
}

describe('while search does not cover notes', () => {
    it.each([
        ['SEARCH_NOT_SET_UP', 'Document search is not set up on this installation, so nobody could find them.'],
        ['SEARCH_NOT_MEASURED', 'Document search is off, because it has not been tested as it works now.'],
        ['NOTES_NOT_MEASURED', 'Document search works, but it has not been tested with notes yet.'],
    ] as const)('says why (%s), takes no file, and still deletes', async (why, sentence) => {
        open({ search: { searchable: false, why }, vault: HELD });
        expect(screen.getByTestId('notes-vault-closed')).toHaveTextContent(sentence);
        expect(screen.queryByTestId('notes-import')).toBeNull();
        expect(screen.getByTestId('notes-vault-totals')).toHaveTextContent('10 notes, 2.0 KB. Search does not find them now.');
        expect(screen.getByRole('button', { name: 'Delete vault' })).toBeEnabled();
    });

    it('offers to cancel an import that was left open, and no new one', async () => {
        open({ search: { searchable: false, why: 'NOTES_NOT_MEASURED' }, vault: { ...HELD, openImport: OPEN } });
        expect(screen.getByTestId('notes-vault-open-import')).toHaveTextContent('because the ZIP file was never kept here. Cancel it.');
    });
});

describe('from the ZIP file to the result', () => {
    it('sends the ticked notes and nothing else', async () => {
        open();
        await choose(VAULT_ZIP);
        await step('folders');
        expect(requests).toEqual([]);
        expect(screen.getByTestId('notes-chosen')).toHaveTextContent('0 notes chosen');
        for (const checkbox of tree().getAllByRole('checkbox')) expect(checkbox).not.toBeChecked();
        expect(screen.getByRole('button', { name: 'Check the notes' })).toBeDisabled();
        expect(screen.getByTestId('notes-left-out-files')).toHaveTextContent('1 file that is not a Markdown note');
        expect(tree().queryByText('Private')).toBeNull();

        fireEvent.click(box(/^Work/));
        fireEvent.click(tree().getByRole('button', { name: 'Subfolders of Work' }));
        expect(box(/^Private/)).toBeChecked();
        fireEvent.click(box(/^Private/));
        expect(box(/^Work/)).toBePartiallyChecked();
        expect(screen.getByTestId('notes-chosen')).toHaveTextContent('2 notes chosen');
        await press('Check the notes');
        await step('review');
        expect(requests).toEqual([]);
        expect(screen.getByTestId('notes-review-folders')).toHaveTextContent('Work, without: Work/Private');

        expect(screen.getByRole('button', { name: 'Start the import' })).toBeDisabled();
        for (const limit of ['A note is sent whole, with its hidden comments', 'A plain password written as words is not recognised', 'you must look through the notes yourself', 'go to the AI provider']) {
            expect(screen.getByTestId('notes-import')).toHaveTextContent(limit);
        }
        await start();
        await step('done');

        expect(posts('/import').map((r) => JSON.parse(r.json))).toEqual([{ folders: ['Work'], expectedNotes: 2 }]);
        expect(posts('/import/batches').map((r) => JSON.parse(r.json))).toEqual([
            {
                importId: 'mine',
                sentBefore: 0,
                notes: [
                    { path: 'Work/plan.md', text: 'the plan' },
                    { path: 'Work/Old/old.md', text: 'old text' },
                ],
            },
        ]);
        const everything = JSON.stringify(requests);
        for (const outside of ['Private', 'diary', 'private words', 'Home', 'letter', 'photo', 'top-secret-name', 'main folder text', 'obsidian', 'Notes.zip']) {
            expect(everything).not.toContain(outside);
        }
        expect(screen.getByTestId('notes-kept')).toHaveTextContent('2 notes are kept.');
        expect(screen.queryByTestId('notes-import-lists')).toBeNull();
        await press('Import another ZIP file');
        await step('choose');
    });

    it('says which notes were not kept and why, and which lost passages', async () => {
        answers = {
            'Work/plan.md': { path: 'Work/plan.md', accepted: true, passagesLeftOut: 2 },
            'Work/Old/old.md': { path: 'Work/Old/old.md', accepted: false, reason: 'LOOKS_LIKE_SECRET' },
        };
        open();
        await toReview([...VAULT_ZIP, { name: 'Work/latin.md', bytes: Uint8Array.of(0xcf, 0xf0) }]);
        expect(screen.getByTestId('notes-not-sent')).toHaveTextContent('Work/latin.md Not saved as UTF-8 text');
        await start();
        await step('done');
        expect(JSON.parse(posts('/import')[0].json)).toMatchObject({ expectedNotes: 3 });
        const refused = screen.getByTestId('notes-refused');
        expect(refused).toHaveTextContent('Work/latin.md Not saved as UTF-8 text');
        expect(refused).toHaveTextContent('Work/Old/old.md Holds something that looks like a password or a key');
        expect(screen.getByText('2 notes were not kept')).toBeInTheDocument();
        expect(screen.getByTestId('notes-shortened')).toHaveTextContent(
            'Work/plan.md 2 passages left out because they read like an instruction to an AI',
        );
        expect(screen.getByTestId('notes-import-lists')).toHaveTextContent('These lists are only on this page.');
    });

    it('takes the main folder alone when only it is ticked', async () => {
        open();
        await toReview(VAULT_ZIP, [/main folder/]);
        await start();
        await step('done');
        expect(JSON.parse(posts('/import')[0].json)).toEqual({ folders: [''], expectedNotes: 1 });
        expect(posts('/import/batches')[0].json).not.toMatch(/Work|Home/);
    });

    it('asks about an outer folder, and leaves it on the names unless told', async () => {
        const inPolicies: ZipEntry[] = [{ name: 'Policies/Leave.md', text: 'a' }, { name: 'Policies/HR/Pay.md', text: 'b' }];
        open();
        await choose(inPolicies);
        await step('folders');
        const outer = screen.getByRole('checkbox', { name: /Leave out the outer folder “Policies”/ });
        expect(outer).not.toBeChecked();
        fireEvent.click(box(/^Policies/));
        fireEvent.click(outer);
        expect(screen.getByTestId('notes-chosen')).toHaveTextContent('2 notes chosen');
        await press('Check the notes');
        await step('review');
        await start();
        await step('done');
        expect(JSON.parse(posts('/import')[0].json).folders).toEqual(['', 'HR']);
        expect(JSON.parse(posts('/import/batches')[0].json).notes.map((n: { path: string }) => n.path)).toEqual(['Leave.md', 'HR/Pay.md']);
    });

    it('names the notes it cannot use before a folder is chosen', async () => {
        open();
        await choose([{ name: 'Work/A -> B.md', text: 'x' }, { name: 'Work/ok.md', text: 'y' }, { name: 'Work/ok.md', text: 'z' }]);
        await step('folders');
        expect(screen.getByText('1 note whose name or folder cannot be used')).toBeInTheDocument();
        expect(screen.getByTestId('notes-badNames')).toHaveTextContent('Work/A -> B.md');
        expect(screen.getByTestId('notes-sameName')).toHaveTextContent('Work/ok.md');
    });

    it('says how much the vault keeps, which is less than what is sent', async () => {
        open();
        await toReview([{ name: 'Work/a.md', text: `hi\n\n%% ${'private '.repeat(900)}%%` }]);
        expect(screen.getByTestId('notes-review-summary')).toHaveTextContent(
            '1 note will be sent. The vault keeps at most 2 B of text from it. It comes from:',
        );
    });

    it('takes the folder of an Obsidian vault off by itself', async () => {
        open();
        await choose([{ name: 'Mine/a/b.md', text: 'x' }, { name: 'Mine/.obsidian/app.json', text: '{}' }]);
        await step('folders');
        expect(screen.queryByRole('checkbox', { name: /outer folder/ })).toBeNull();
        expect(box(/^a/)).toBeInTheDocument();
    });

    it.each([
        ['an empty ZIP', [], 'This ZIP file holds no Markdown notes (.md files).'],
        ['too many folders', Array.from({ length: 101 }, (_, i) => ({ name: `${i}/${'d/'.repeat(49)}a.md`, text: 'x' })), 'more than 5,000 folders'],
        ['a password', [{ name: 'a.md', text: 'x', encrypted: true }], 'This ZIP file has a password.'],
    ] as [string, ZipEntry[], string][])('explains %s and takes another file', async (_what, entries, sentence) => {
        open();
        await choose(entries);
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(sentence));
        await choose(VAULT_ZIP);
        await step('folders');
    });

    it('refuses more notes than an import takes, naming the folders that hold most', async () => {
        const many: ZipEntry[] = Array.from({ length: 1001 }, (_, i) => ({ name: `Daily/${i}.md`, text: `day ${i}`, stored: true }));
        open();
        await choose([...many, { name: 'Work/plan.md', text: 'x' }]);
        await step('folders');
        fireEvent.click(box(/^Daily/));
        expect(screen.getByTestId('notes-too-many')).toHaveTextContent('A vault holds at most 1,000 notes, and a new import replaces the notes of the last one.');
        expect(screen.getByTestId('notes-too-many')).toHaveTextContent(/Daily: 1,?001 notes/);
        expect(screen.getByRole('button', { name: 'Check the notes' })).toBeDisabled();
        await press('Choose another file');
        await step('choose');
    });

    it('refuses more text than a vault holds, before anything is sent', async () => {
        const large: ZipEntry[] = Array.from({ length: 60 }, (_, i) => ({ name: `Big/${i}.md`, text: `${i} ${'words '.repeat(17_000)}` }));
        open();
        await toReview(large, [/^Big/]);
        expect(screen.getByTestId('notes-too-large')).toHaveTextContent('at most 5.0 MB of text');
        expect(screen.getByTestId('notes-review-summary')).not.toHaveTextContent('will be sent');
        expect(screen.getByRole('button', { name: 'Start the import' })).toBeDisabled();
        await press('Back to the folders');
        await step('folders');
        expect(box(/^Big/)).toBeChecked();
        expect(requests).toEqual([]);
    });

    it('shows why a start was refused and stays on the step', async () => {
        replies = { 'POST /import': [refuse(409, 'NOTES_NOT_SEARCHABLE', {}, 'Search does not cover notes yet.')] };
        open();
        await toReview();
        await start();
        await waitFor(() => expect(screen.getByTestId('notes-start-error')).toHaveTextContent('Search does not cover notes yet.'));
        await press('Start the import');
        await step('done');
    });
});

describe('an import that does not go straight through', () => {
    it('shows an import that was opened although no answer came back', async () => {
        replies = { 'POST /import': Array(6).fill('LOST') };
        open();
        await toReview();
        // Not sooner: unpacking a note takes real time.
        jest.useFakeTimers();
        view = searchable({ ...HELD, openImport: OPEN });
        await start();
        await act(async () => void (await jest.advanceTimersByTimeAsync(40_000)));
        expect(screen.getByTestId('notes-start-error')).toHaveTextContent('The import could not be started');
        expect(screen.getByTestId('notes-vault-open-import')).toBeInTheDocument();
    });

    it('stops when the check does not answer, goes on, and sends the same batch', async () => {
        replies = { 'POST /import/batches': Array(6).fill(refuse(503, 'NOTES_CHECK_UNAVAILABLE')) };
        open();
        await toReview();
        // Not sooner: unpacking a note takes real time.
        jest.useFakeTimers();
        await start();
        await act(async () => void (await jest.advanceTimersByTimeAsync(40_000)));
        await step('stopped');
        expect(screen.getByTestId('notes-stopped')).toHaveTextContent('Go on in a few minutes.');
        await press('Go on');
        await step('done');
        expect(new Set(posts('/import/batches').map((r) => r.json)).size).toBe(1);
        expect(posts('/import')).toHaveLength(1);
    });

    it('asks for the exact number before it removes many notes, also when the number changes', async () => {
        view = searchable(HELD);
        replies = {
            'POST /import/finish': [
                refuse(409, 'NOTES_WOULD_BE_LOST', { removing: 8, staying: 2 }),
                refuse(409, 'NOTES_WOULD_BE_LOST', { removing: 9, staying: 1 }),
            ],
        };
        open();
        await toReview();
        expect(screen.getByTestId('notes-review-removal')).toBeInTheDocument();
        await start();
        await step('removal');
        const button = () => document.getElementById('notes-removal-confirm')!;
        const type = (value: string) => fireEvent.change(document.getElementById('notes-removal-number')!, { target: { value } });
        expect(screen.getByTestId('notes-removal')).toHaveTextContent('8 notes the vault held would be removed');
        type('9');
        expect(button()).toBeDisabled();
        type('8');
        await act(async () => void fireEvent.click(button()));
        await waitFor(() => expect(screen.getByTestId('notes-removal')).toHaveTextContent('9 notes'));
        expect(button()).toBeDisabled();
        type('9');
        await act(async () => void fireEvent.click(button()));
        await step('done');
        expect(posts('/import/finish').map((r) => JSON.parse(r.json).confirmRemoval)).toEqual([undefined, 8, 9]);
        expect(posts('/import/batches')).toHaveLength(1);
    });

    it('cancels in the middle of a batch: sends nothing more and says what happened to the notes', async () => {
        replies = { 'POST /import/batches': ['HANGS'] };
        open();
        await toReview();
        await start();
        await step('sending');
        expect(screen.queryByRole('button', { name: 'Delete vault' })).toBeNull();
        await confirmCancel();
        await step('choose');
        expect(screen.getByTestId('notes-vault-notice')).toHaveTextContent('the new notes it brought were deleted');
        expect(posts('/import/cancel').map((r) => r.json)).toEqual(['{"importId":"mine"}']);
        expect(posts('/import/batches')).toHaveLength(1);
        expect(posts('/import/finish')).toHaveLength(0);
    });

    it('can try a failed cancel again, or go on with the import', async () => {
        replies = {
            'POST /import/batches': ['HANGS'],
            'POST /import/cancel': [{ status: 403, body: { error: { code: 'FORBIDDEN', message: 'Not now.' } } }],
        };
        open();
        await toReview();
        await start();
        await step('sending');
        await confirmCancel();
        await step('stopped');
        await waitFor(() => expect(screen.getByTestId('notes-import-cancel-error')).toHaveTextContent('Not now.'));
        await press('Go on');
        await step('done');
    });

    it('says that it waits when the server asks it to, at the start and between batches', async () => {
        const later = { status: 429, body: { error: { code: 'RATE_LIMITED', retryAfterSeconds: 55 } } };
        replies = { 'POST /import': [later], 'POST /import/batches': [later] };
        open();
        await toReview();
        jest.useFakeTimers();
        await start();
        await act(async () => void (await jest.advanceTimersByTimeAsync(50_000)));
        expect(screen.getByTestId('notes-import')).toHaveAttribute('data-step', 'review');
        expect(screen.getByTestId('notes-waiting')).toHaveTextContent('Waiting for the server.');
        await act(async () => void (await jest.advanceTimersByTimeAsync(10_000)));
        await step('sending');
        expect(screen.getByTestId('notes-waiting')).toHaveAttribute('role', 'status');
        await act(async () => void (await jest.advanceTimersByTimeAsync(60_000)));
        await step('done');
        expect(screen.queryByTestId('notes-waiting')).toBeNull();
    });

    it('goes on after the person has signed in again in another window', async () => {
        const signedOut = { status: 401, body: { error: 'Unauthorized' } };
        replies = { 'POST /import': [signedOut], 'POST /import/batches': [signedOut] };
        open();
        await toReview();
        await start();
        await waitFor(() => expect(screen.getByTestId('notes-start-error')).toHaveTextContent('You are signed out. Sign in in another window'));
        await press('Start the import');
        await step('stopped');
        expect(screen.getByTestId('notes-stopped')).toHaveTextContent('You are signed out. Sign in in another window, then go on here.');
        await press('Go on');
        await step('done');
        expect(new Set(posts('/import/batches').map((r) => r.json)).size).toBe(1);
    });

    it('does not call its own import unfinished while the vault is read again', async () => {
        open();
        await toReview();
        view = searchable({ ...HELD, openImport: { ...OPEN, importId: 'mine' } });
        // The first read comes after the start, the second after the finish.
        replies = { 'GET ': [{ status: 200, body: view }, 'HANGS'] };
        await start();
        await step('done');
        expect(requests.filter((r) => r.method === 'GET')).toHaveLength(2);
        expect(screen.getByTestId('notes-vault-held')).toHaveTextContent('10 notes');
        expect(screen.queryByTestId('notes-vault-open-import')).toBeNull();
    });

    it('starts again when another import took its place', async () => {
        replies = { 'POST /import/batches': [refuse(409, 'IMPORT_REPLACED', {}, 'This import is no longer running.')] };
        open();
        await toReview();
        await start();
        await step('stopped');
        expect(screen.getByTestId('notes-stopped')).toHaveTextContent('This import is no longer running.');
        expect(screen.queryByRole('button', { name: 'Cancel the import' })).toBeNull();
        await press('Start again');
        await step('choose');
    });

    it('keeps the reasons in sight when no note was accepted, and offers the cancel', async () => {
        answers = { 'Home/letter.md': { path: 'Home/letter.md', accepted: false, reason: 'EMPTY' } };
        replies = { 'POST /import/finish': [refuse(409, 'NO_NOTE_ACCEPTED', { refused: 1 }, 'None of the notes could be accepted.')] };
        open();
        await toReview(VAULT_ZIP, [/^Home/]);
        await start();
        await step('stopped');
        expect(screen.getByTestId('notes-refused')).toHaveTextContent('Home/letter.md No text');
        expect(screen.queryByRole('button', { name: 'Go on' })).toBeNull();
        await confirmCancel();
        await step('choose');
    });

    it('warns before the page is left while it sends, and not before', async () => {
        replies = { 'POST /import/batches': ['HANGS'] };
        const leaves = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
        const { unmount } = open();
        await toReview();
        expect(leaves()).toBe(false);
        await start();
        await step('sending');
        expect(leaves()).toBe(true);
        unmount();
        expect(leaves()).toBe(false);
        expect(posts('/import/finish')).toHaveLength(0);
    });
});

describe('an import found open', () => {
    it('says it cannot go on, and is cancelled', async () => {
        open(searchable({ ...HELD, openImport: OPEN }));
        const notice = screen.getByTestId('notes-vault-open-import');
        expect(notice).toHaveTextContent('25 of 60 notes arrived.');
        expect(notice).toHaveTextContent('25 new notes are stored, and search does not find them.');
        expect(notice).toHaveTextContent('it cannot go on, because the ZIP file was never kept here');
        view = searchable(HELD);
        await confirmCancel();
        await waitFor(() => expect(screen.queryByTestId('notes-vault-open-import')).toBeNull());
        expect(posts('/import/cancel').map((r) => r.json)).toEqual(['{"importId":"left-open"}']);
        expect(screen.getByTestId('notes-vault-notice')).toBeInTheDocument();
    });

    it('is not called open once it is cancelled, and the keyboard goes on from the result', async () => {
        open(searchable({ ...HELD, openImport: OPEN }));
        replies = { 'GET ': ['HANGS'] };
        await confirmCancel();
        await waitFor(() => expect(screen.getByTestId('notes-vault-notice')).toHaveTextContent('The import was cancelled'));
        expect(screen.queryByTestId('notes-vault-open-import')).toBeNull();
        await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 100))));
        expect(document.activeElement).toContainElement(screen.getByTestId('notes-vault-notice'));
        expect(document.body).not.toHaveFocus();
    });

    it('is replaced by a new one, and the page does not call its own import left open', async () => {
        replies = { 'POST /import/batches': ['HANGS'] };
        open(searchable({ ...HELD, openImport: OPEN }));
        await toReview();
        view = searchable({ ...HELD, openImport: { ...OPEN, importId: 'mine' } });
        await start();
        await step('sending');
        await waitFor(() => expect(screen.queryByTestId('notes-vault-open-import')).toBeNull());
    });

    it('says so when it no longer runs', async () => {
        replies = { 'POST /import/cancel': [refuse(409, 'IMPORT_REPLACED')] };
        open(searchable({ ...HELD, openImport: OPEN }));
        await confirmCancel();
        await waitFor(() => expect(screen.getByTestId('notes-vault-notice')).toHaveTextContent('was no longer running'));
    });
});

describe('what the vault holds', () => {
    it('names the folders, who started it and what was left out', () => {
        open(
            searchable({
                ...HELD,
                passagesLeftOut: 3,
                lastImport: { finishedAt: '2026-12-20T10:00:00.000Z', choice: { ...CHOICE, folders: ['', 'Work'], refused: 4 } },
            }),
        );
        const card = screen.getByTestId('notes-vault-held');
        expect(card).toHaveTextContent('10 notes, 2.0 KB. Search can find 10 of 10.');
        expect(card).toHaveTextContent('Started by Mira Member.');
        expect(card).toHaveTextContent('3 passages were left out of the notes, because they read like an instruction to an AI.');
        expect(card).toHaveTextContent('4 of the notes that were sent were not accepted.');
        expect(within(screen.getByTestId('notes-vault-folders')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            "The vault's main folder",
            'Work',
        ]);
    });

    it('asks again until search has read every note, and stops after five minutes', async () => {
        jest.useFakeTimers();
        view = searchable({ ...HELD, indexed: 4 });
        open();
        expect(screen.getByTestId('notes-vault-reading')).toHaveTextContent('still reading');
        await act(async () => void (await jest.advanceTimersByTimeAsync(11_000)));
        const asked = requests.length;
        expect(asked).toBeGreaterThan(0);
        await act(async () => void (await jest.advanceTimersByTimeAsync(6 * 60_000)));
        expect(screen.getByTestId('notes-vault-reading')).toHaveTextContent('longer than usual');
        const total = requests.length;
        await act(async () => void (await jest.advanceTimersByTimeAsync(60_000)));
        expect(requests).toHaveLength(total);
    });

    it('is deleted only after the word is typed', async () => {
        open(searchable(HELD));
        await press('Delete vault');
        const dialog = within(await screen.findByRole('dialog'));
        const confirm = dialog.getByRole('button', { name: 'Delete vault' });
        expect(confirm).toBeDisabled();
        fireEvent.change(dialog.getByLabelText(/Type acme to confirm/), { target: { value: 'acme' } });
        replies = { 'DELETE ': [{ status: 500, body: null }] };
        await act(async () => void fireEvent.click(confirm));
        expect(await dialog.findByRole('alert')).toHaveTextContent('The vault could not be deleted. Try again.');
        view = searchable(null);
        await act(async () => void fireEvent.click(confirm));
        await waitFor(() => expect(screen.getByTestId('notes-vault-held')).toHaveTextContent('There are no notes here.'));
        expect(requests.filter((r) => r.method === 'DELETE')).toHaveLength(2);
        expect(screen.queryByRole('button', { name: 'Delete vault' })).toBeNull();
    });

    it('does not say that notes are kept once the vault is deleted', async () => {
        open();
        await toReview();
        view = searchable(HELD);
        await start();
        await step('done');
        await press('Delete vault');
        const dialog = within(await screen.findByRole('dialog'));
        fireEvent.change(dialog.getByLabelText(/Type acme to confirm/), { target: { value: 'acme' } });
        replies = { 'GET ': ['HANGS'] };
        await act(async () => void fireEvent.click(dialog.getByRole('button', { name: 'Delete vault' })));
        await step('choose');
        expect(screen.queryByTestId('notes-kept')).toBeNull();
        expect(screen.getByTestId('notes-vault-held')).toHaveTextContent('There are no notes here.');
        await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 100))));
        expect(document.activeElement).toContainElement(screen.getByTestId('notes-vault-notice'));
        expect(document.body).not.toHaveFocus();
    });
});

it('has words for every reason in both languages', () => {
    for (const reason of NOTE_REFUSALS) expect(LEFT_OUT_KEY[reason]).toBeDefined();
    for (const key of Object.values(LEFT_OUT_KEY)) {
        for (const locale of ['en', 'bg'] as const) expect(catalogValue(locale, `admin.${key}`)).not.toBe('');
    }
});

it('is accessible at each step, and reads in Bulgarian', async () => {
    mockLocale = 'bg';
    const { container } = open(searchable({ ...HELD, openImport: OPEN }));
    expect(await axe(container)).toHaveNoViolations();
    await choose(VAULT_ZIP);
    await step('folders');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(box(/^Work/));
    await press('Проверете бележките');
    await step('review');
    expect(await axe(container)).toHaveNoViolations();
    expect(container.textContent).toContain('Ще се изпратят 3 бележки');
});
