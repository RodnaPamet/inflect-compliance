/**
 * The evidence ZIP import on screen: how an archive of any size is sent, how
 * each import stands, and which files it left out and why, in both languages.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';

import { EvidenceBulkImportModal } from '@/app/t/[tenantSlug]/(app)/evidence/EvidenceBulkImportModal';
import { EvidenceImportNotice } from '@/app/t/[tenantSlug]/(app)/evidence/EvidenceImports';
import { announceSaved } from '@/lib/upload/any-size';
import { ENTRY_ERRORS, ENTRY_SKIPS, type EvidenceImportListed } from '@/lib/upload/archive-import';
import { UploadHttpError } from '@/lib/upload/upload-with-progress';
import { bigFile, MB, UPLOADS } from '../helpers/uploads-server';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), refresh: jest.fn() }),
    usePathname: () => '/t/acme/evidence',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantApiUrl: () => (path: string) => `/api/t/acme${path}` }));
jest.mock('@/components/ui/entity-picker', () => ({
    EntityPicker: ({ onChange }: { onChange: (id: string) => void }) => <button type="button" onClick={() => onChange('c1')}>choose a control</button>,
}));
const sendInPieces = jest.fn();
jest.mock('@/lib/upload/any-size', () => ({
    ...jest.requireActual('@/lib/upload/any-size'),
    sendInPieces: (...args: unknown[]) => sendInPieces(...args),
}));
const oneRequest = jest.fn();
jest.mock('@/lib/upload/upload-with-progress', () => ({
    ...jest.requireActual('@/lib/upload/upload-with-progress'),
    uploadWithProgress: (...args: unknown[]) => oneRequest(...args),
}));

const LIST = '/api/t/acme/evidence/imports';
let answers: Record<string, unknown>;
const asked: string[] = [];

const imported = (over: Partial<EvidenceImportListed> = {}): EvidenceImportListed => ({
    jobId: 'imp-1', fileName: 'pack.zip', state: 'active', progress: null, waitsForRoom: false, result: null,
    failure: null, failedReason: null, createdAt: '2026-12-27T10:00:00.000Z', endedAt: null, ...over,
});
const ended = (extracted: number, skipped = 0, errored = 0): Partial<EvidenceImportListed> => ({
    state: 'completed', progress: { extracted, skipped, errored, totalEntries: extracted + skipped + errored },
    result: { details: { extracted, skipped, errored } }, endedAt: '2026-12-27T10:05:00.000Z',
});
const has = (...imports: EvidenceImportListed[]) => { answers[LIST] = { imports }; };

beforeEach(() => {
    mockLocale = 'en';
    answers = {};
    has();
    asked.length = 0;
    sendInPieces.mockReset().mockResolvedValue(undefined);
    oneRequest.mockReset().mockResolvedValue({ jobId: 'imp-1' });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        asked.push(url);
        const body = answers[url];
        const ok = body !== undefined;
        return { ok, status: ok ? 200 : 500, headers: new Headers(), json: async () => body ?? {}, text: async () => JSON.stringify(body ?? {}) } as Response;
    }) as typeof fetch;
});

const fresh = (ui: React.ReactNode) => render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>{ui}</SWRConfig>,
);
const openForm = () => {
    const setOpen = jest.fn();
    fresh(<EvidenceBulkImportModal open setOpen={setOpen} tenantSlug="acme" apiUrl={(path) => `/api/t/acme${path}`} canEditControlLinks />);
    return setOpen;
};
const zip = (sizeBytes: number) => bigFile('pack.zip', sizeBytes);
const pick = async (file: File) => {
    await waitFor(() => expect(document.getElementById('bulk-import-input')).not.toBeNull());
    await act(async () => { fireEvent.change(document.getElementById('bulk-import-input')!, { target: { files: [file] } }); });
};
const submit = () => act(async () => { fireEvent.submit(document.getElementById('bulk-import-form')!); });
const importRow = () => screen.findByTestId('evidence-import-imp-1');

describe('sending an archive', () => {
    const fillIn = () => {
        fireEvent.click(screen.getByText('choose a control'));
        fireEvent.change(document.getElementById('bulk-import-folder-input')!, { target: { value: ' Q3 ' } });
    };

    it('over 25 MB goes in pieces with the control and the folder, and the form makes way for the uploads list', async () => {
        const setOpen = openForm();
        const file = zip(3000 * MB);
        await pick(file);
        fillIn();
        await submit();
        expect(sendInPieces).toHaveBeenCalledWith(UPLOADS, file, { purpose: 'EVIDENCE_ARCHIVE', details: { controlId: 'c1', folder: 'Q3' } });
        expect(oneRequest).not.toHaveBeenCalled();
        expect(setOpen).toHaveBeenCalledWith(false);
    });

    it('up to 25 MB goes in one request, and its import joins the list in the form', async () => {
        const setOpen = openForm();
        await pick(zip(25 * MB));
        fillIn();
        has(imported({ state: 'waiting' }));
        await submit();
        const [url, form] = oneRequest.mock.calls[0] as [string, FormData];
        expect(url).toBe(LIST);
        expect([form.get('controlId'), form.get('folder')]).toEqual(['c1', 'Q3']);
        expect(sendInPieces).not.toHaveBeenCalled();
        expect(await importRow()).toHaveTextContent('Queued');
        expect(setOpen).not.toHaveBeenCalled();
    });

    it.each([
        ['in pieces', 40 * MB, () => sendInPieces.mockRejectedValue(new Error('You already have three unfinished uploads.')), 'You already have three unfinished uploads.'],
        ['in pieces, without words', 40 * MB, () => sendInPieces.mockRejectedValue(new Error('')), 'Bulk import failed'],
        ['in one request', MB, () => oneRequest.mockRejectedValue(new UploadHttpError(409, '', { error: { message: 'You already have ten unfinished ZIP imports.' } })), 'You already have ten unfinished ZIP imports.'],
    ])('refused %s: the form stays, says why, and sends nothing twice', async (_how, size, refuse, words) => {
        refuse();
        const setOpen = openForm();
        await pick(zip(size));
        await submit();
        expect(await screen.findByTestId('evidence-bulk-import-error')).toHaveTextContent(words);
        expect(setOpen).not.toHaveBeenCalled();
        // The button waits for an archive to be chosen again, and is not left "Uploading".
        const button = document.getElementById('bulk-import-submit-btn')!;
        expect(button).toBeDisabled();
        expect(button).toHaveTextContent('Start import');
        await pick(zip(size));
        expect(button).toBeEnabled();
    });

    it.each(['en', 'bg'] as const)('promises no size in %s', async (locale) => {
        mockLocale = locale;
        openForm();
        await waitFor(() => expect(document.getElementById('bulk-import-form')).not.toBeNull());
        const form = document.getElementById('bulk-import-form')!;
        expect(form).toHaveTextContent(locale === 'en' ? 'Any size: a large archive can be paused and resumed.' : 'Без ограничение за размера');
        expect(form.textContent).not.toMatch(/\d+ ?MB/);
    });
});

describe('how an import stands', () => {
    it.each([
        ['waiting its turn', imported({ state: 'waiting' }), ['Queued'], ['На опашка']],
        ['reading the list of files', imported(), ['Running', "Reading the archive's list of files"], ['В ход', 'Чете се списъкът']],
        ['part of the way', imported({ progress: { extracted: 30, skipped: 3, errored: 1, totalEntries: 500 } }),
            ['34 of 500 files · 30 imported · 4 left out'], ['34 от 500 файла · 30 импортирани · 4 пропуснати']],
        ['waiting for room', imported({ waitsForRoom: true, progress: { extracted: 1, skipped: 0, errored: 0, totalEntries: 2 } }),
            ['Waiting for free space on the server.'], ['Изчаква свободно място на сървъра.']],
        ['done', imported(ended(21)), ['Completed', '21 files imported'], ['Завършено', '21 импортирани файла']],
        ['done with nothing taken', imported(ended(0, 1)), ['0 files imported', '1 file left out'], ['0 импортирани файла', '1 пропуснат файл']],
        ['stopped', imported({ ...ended(5), state: 'failed', failure: { code: 'NO_SPACE', message: 'There is not enough room.' } }),
            ['Failed', '5 files imported', 'There is not enough room.'], ['Неуспешно', '5 импортирани файла']],
    ])('%s, in both languages', async (_case, one, english, bulgarian) => {
        for (const [locale, words] of [['en', english], ['bg', bulgarian]] as const) {
            mockLocale = locale;
            has(one);
            openForm();
            const shown = await importRow();
            for (const said of ['pack.zip', ...words]) expect(shown).toHaveTextContent(said);
            // The person never sees our own id or the server's word for the state.
            expect(shown.textContent).not.toMatch(/imp-1|\bwaiting\b|\bactive\b/);
            cleanup();
        }
    });

    it.each([
        ['en', 'Only the 20 imports that ended last are listed.'],
        ['bg', 'Показани са само последните 20 завършили импорта.'],
    ] as const)('says in %s when more have ended than it lists, and only then', async (locale, words) => {
        mockLocale = locale;
        has(imported(ended(1)));
        openForm();
        await importRow();
        expect(screen.queryByText(words)).toBeNull();
        cleanup();
        answers[LIST] = { imports: [imported(ended(1))], endedCut: true };
        openForm();
        expect(await screen.findByText(words)).toBeInTheDocument();
    });

    it('its bar counts files, and says so to a screen reader', async () => {
        has(imported({ progress: { extracted: 30, skipped: 3, errored: 1, totalEntries: 500 } }));
        openForm();
        const bar = within(await importRow()).getByRole('progressbar', { name: 'Import progress for pack.zip' });
        expect(bar).toHaveAttribute('aria-valuenow', '34');
        expect(bar).toHaveAttribute('aria-valuemax', '500');
    });

    it('says when the state could not be read, and asks again when told to', async () => {
        delete answers[LIST];
        openForm();
        expect(await screen.findByText(/The state of your imports could not be read/)).toBeInTheDocument();
        has(imported({ state: 'waiting' }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(await importRow()).toHaveTextContent('Queued');
        expect(screen.queryByText(/could not be read/)).toBeNull();
    });
});

describe('the files an import left out', () => {
    const openList = async () => {
        const details = (await importRow()).querySelector('details')!;
        await act(async () => { details.open = true; fireEvent(details, new Event('toggle')); });
    };

    it('are asked for only when opened, then named with the reason, as text', async () => {
        has(imported(ended(1, 3)));
        answers[`${LIST}/imp-1`] = { ...imported(), result: { details: { extracted: 1, skipped: 3, errored: 0, skipReasons: [
            { path: 'q3/tool.exe', reason: 'extension-not-allowed' },
            { path: 'q3/<b>odd</b>.pdf', reason: 'a-reason-this-build-does-not-know' },
        ] } } };
        openForm();
        await importRow();
        expect(asked).not.toContain(`${LIST}/imp-1`);
        await openList();
        await screen.findByText(/tool\.exe/);
        const list = screen.getByRole('list', { name: '3 files left out' });
        expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            `q3/tool.exe: ${en.evidence.bulkImport.leftOutReasons['extension-not-allowed']}`,
            `q3/<b>odd</b>.pdf: ${en.evidence.bulkImport.leftOutReasons.other}`,
        ]);
        // The report has a length of its own, and the list never passes for whole.
        expect(await importRow()).toHaveTextContent('The first 2 of 3 are listed.');
    });

    it('say when the list could not be read', async () => {
        has(imported(ended(1, 3)));
        openForm();
        await openList();
        expect(await screen.findByText(/The list could not be read/)).toBeInTheDocument();
    });

    it('every reason has its words in both languages', () => {
        for (const messages of [en, bg]) {
            expect(Object.keys(messages.evidence.bulkImport.leftOutReasons).sort()).toEqual([...ENTRY_SKIPS, ...ENTRY_ERRORS, 'other'].sort());
        }
    });
});

describe('above the evidence table', () => {
    const watch = () => {
        const seen = { onShow: jest.fn(), onEnded: jest.fn() };
        fresh(<EvidenceImportNotice {...seen} />);
        return seen;
    };
    const notice = () => screen.findByTestId('evidence-import-notice');
    /** The archive sent in pieces has arrived, which is one of the moments the page asks again. */
    const askAgain = () => act(async () => announceSaved({ purpose: 'EVIDENCE_ARCHIVE', targetId: null, recordId: 'imp-1', kind: 'CREATED' }));

    it('says nothing without an import, nor about one that ended before the page opened', async () => {
        has(imported(ended(3)));
        const { onEnded } = watch();
        await waitFor(() => expect(asked).toEqual([LIST]));
        await askAgain();
        await waitFor(() => expect(asked).toHaveLength(2));
        expect(screen.queryByTestId('evidence-import-notice')).toBeNull();
        expect(onEnded).not.toHaveBeenCalled();
    });

    it.each([['en', '1 ZIP import is under way.'], ['bg', 'Импортира се 1 ZIP архив.']] as const)('in %s names an import that began once its archive had arrived, and opens the list', async (locale, words) => {
        mockLocale = locale;
        const { onShow } = watch();
        await waitFor(() => expect(asked).toHaveLength(1));
        has(imported());
        await askAgain();
        expect(await notice()).toHaveTextContent(words);
        fireEvent.click(document.getElementById('evidence-imports-show')!);
        expect(onShow).toHaveBeenCalled();
    });

    it('another kind of file that arrives is not asked about', async () => {
        watch();
        await waitFor(() => expect(asked).toHaveLength(1));
        await act(async () => announceSaved({ purpose: 'EVIDENCE_FILE', targetId: null, recordId: 'ev-1', kind: 'CREATED' }));
        expect(asked).toHaveLength(1);
    });

    it.each([
        ['with files left out', ended(480, 18, 2), 'pack.zip: 480 files imported. 20 files left out.'],
        ['stopped', { ...ended(5), state: 'failed' as const, failure: { code: 'NO_SPACE' as const, message: 'There is not enough room.' } }, 'pack.zip: There is not enough room.'],
    ])('says how it ended (%s), has the table read again once, and goes when dismissed', async (_how, end, words) => {
        has(imported());
        const { onEnded } = watch();
        await notice();
        has(imported(end));
        await askAgain();
        await waitFor(async () => expect(await notice()).toHaveTextContent(words));
        await askAgain();
        expect(onEnded).toHaveBeenCalledTimes(1);
        fireEvent.click(within(await notice()).getByRole('button', { name: /dismiss/i }));
        expect(screen.queryByTestId('evidence-import-notice')).toBeNull();
    });

    it('sees an import that began and ended between two answers', async () => {
        const { onEnded } = watch();
        await waitFor(() => expect(asked).toHaveLength(1));
        has(imported(ended(2)));
        await askAgain();
        expect(await notice()).toHaveTextContent('pack.zip: 2 files imported.');
        expect(onEnded).toHaveBeenCalledTimes(1);
    });

    it('asks every three seconds while one is under way, rarely while it waits for room, and stops at the end', async () => {
        jest.useFakeTimers();
        try {
            has(imported());
            watch();
            // A second at a time: React shows an answer only once each step ends.
            const pass = async (ms: number) => {
                for (let gone = 0; gone < ms; gone += 1000) await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
            };
            await pass(10_000);
            expect(asked).toHaveLength(4);
            has(imported({ waitsForRoom: true }));
            await pass(3_000);
            const before = asked.length;
            await pass(27_000);
            expect(asked).toHaveLength(before);
            has(imported(ended(1)));
            await pass(4_000);
            const after = asked.length;
            expect(after).toBe(before + 1);
            await pass(60_000);
            expect(asked).toHaveLength(after);
        } finally {
            jest.useRealTimers();
        }
    });
});
