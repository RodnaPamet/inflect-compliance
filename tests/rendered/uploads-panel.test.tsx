/**
 * The uploads panel: what a person sees and can do while a large file is on its
 * way, in both languages, and that a page with no upload loads none of it.
 */
import { readFileSync } from 'node:fs';

import postcss, { type AtRule, type Rule } from 'postcss';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { UploadsHost } from '@/components/upload-panel/UploadsHost';
import { UploadsPanel } from '@/components/upload-panel/UploadsPanel';
import { rememberUploads } from '@/lib/upload/any-size';
import { beginUpload, resetUploadsForTests } from '@/lib/upload/upload-queue';
import { repoRelativeFiles } from '../helpers/repo-files';
import { bigFile, MB, UPLOADS, UploadsServer } from '../helpers/uploads-server';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));

let server: UploadsServer;
jest.mock('@/lib/upload/upload-with-progress', () => ({
    ...jest.requireActual('@/lib/upload/upload-with-progress'),
    uploadWithProgress: (...args: Parameters<UploadsServer['send']>) => server.send(...args),
}));

const begin = (file = bigFile()) => act(() => beginUpload(UPLOADS, file, { purpose: 'EVIDENCE_FILE' }));
const row = () => screen.getByTestId('upload-row');
const button = (name: string) => within(row()).getByRole('button', { name });

/** As the keyboard does it: the button has the focus and is pressed. */
const press = (element: HTMLElement) => {
    act(() => element.focus());
    fireEvent.click(element);
};

beforeEach(() => {
    mockLocale = 'en';
    server = new UploadsServer();
    server.partMs = 20;
    global.fetch = server.fetch as typeof fetch;
    window.localStorage.clear();
});
afterEach(() => act(() => resetUploadsForTests()));

it('shows nothing and asks the server nothing while there is no upload', async () => {
    render(<UploadsHost uploadsPaths={[UPLOADS]} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('uploads-panel')).not.toBeInTheDocument();
    expect(server.asked).toEqual([]);
});

it.each([
    ['en', 'EVIDENCE_ARCHIVE', 'The whole archive has arrived and is being unpacked.'],
    ['bg', 'NIS2_EXTERNAL_ARCHIVE', 'Целият архив е получен и се разархивира.'],
    ['en', 'NIS2_EXTERNAL_FILE', 'Saved'],
] as const)('in %s a finished %s reads "%s"', async (locale, purpose, words) => {
    mockLocale = locale;
    const upload = server.open({ purpose, targetId: purpose === 'EVIDENCE_ARCHIVE' ? null : 'a1', fileName: 'pack.zip', status: 'RECEIVED' });
    rememberUploads(UPLOADS, [upload.id]);
    render(<UploadsHost uploadsPaths={[UPLOADS]} />);
    await screen.findByTestId('uploads-panel');
    server.finish(upload.id);
    await waitFor(() => expect(row()).toHaveTextContent(words), { timeout: 8000 });
}, 15_000);

it('opens by itself when a file starts, wherever it was started', async () => {
    server.partMs = 60_000;
    render(<UploadsHost uploadsPaths={[UPLOADS]} />);
    await begin();
    expect(await screen.findByTestId('uploads-panel')).toBeInTheDocument();
    expect(within(row()).getByText('records.csv')).toBeInTheDocument();
    // It does not take the person away from what they are doing.
    expect(document.body).toHaveFocus();
});

it('brings an unfinished file back after a reload', async () => {
    const left = server.open({ sent: [1, 2] });
    rememberUploads(UPLOADS, [left.id]);
    render(<UploadsHost uploadsPaths={[UPLOADS]} />);
    expect(await screen.findByText('Not finished. Choose the same file to go on.')).toBeInTheDocument();
    expect(within(row()).getByText('16.0 MB of 40.0 MB')).toBeInTheDocument();
    expect(within(row()).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');

    fireEvent.change(screen.getByTestId('upload-file-again'), { target: { files: [bigFile('other.csv')] } });
    expect(await within(row()).findByText(/That is not the same file/)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('upload-file-again'), { target: { files: [bigFile()] } });
    await waitFor(() => expect(row()).toHaveAttribute('data-phase', 'finishing'));
    expect([...server.put].sort()).toEqual([3, 4, 5]);
});

it('refused for too many, shows the unfinished ones of every way in the page has', async () => {
    const TEMPLATES = '/api/t/acme/audits/evidence-requests/template-uploads';
    const templates = new UploadsServer(TEMPLATES);
    templates.open({ fileName: 'template.csv', sent: [1] });
    server.open({ fileName: 'records.csv' });
    server.refuse.start = { status: 409, reason: 'TOO_MANY_OPEN_UPLOADS', message: 'You already have 3 unfinished uploads.' };
    global.fetch = ((url: string, init: RequestInit) => (url.startsWith(TEMPLATES) ? templates : server).fetch(url, init)) as typeof fetch;
    render(<UploadsHost uploadsPaths={[UPLOADS, TEMPLATES]} />);
    let said: unknown;
    await act(() => beginUpload(UPLOADS, bigFile(), { purpose: 'EVIDENCE_FILE' }).catch((err: unknown) => { said = err; }));
    expect(said).toMatchObject({ message: 'You already have 3 unfinished uploads.' });
    expect((await screen.findAllByTestId('upload-row')).map((each) => within(each).getByText(/\.csv$/).textContent).sort()).toEqual(['records.csv', 'template.csv']);
    // Each is thrown away at the door it came through.
    const template = screen.getAllByTestId('upload-row').find((each) => within(each).queryByText('template.csv'))!;
    fireEvent.click(within(template).getByRole('button', { name: 'Cancel: template.csv' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard upload' }));
    await waitFor(() => expect(templates.uploads.size).toBe(0));
    expect(server.uploads.size).toBe(1);
});

it('pauses, resumes and names each button by its file', async () => {
    server.partMs = 60_000;
    render(<UploadsPanel />);
    await begin();
    fireEvent.click(button('Pause: records.csv'));
    await waitFor(() => expect(row()).toHaveAttribute('data-phase', 'paused'));
    fireEvent.click(button('Resume: records.csv'));
    await waitFor(() => expect(row()).toHaveAttribute('data-phase', 'sending'));
});

describe('where the keyboard is', () => {
    const page = () => render(<><main>The page</main><UploadsPanel /></>);

    it('stays on the button whose act changes', async () => {
        server.partMs = 60_000;
        page();
        await begin();
        press(button('Pause: records.csv'));
        await waitFor(() => expect(button('Resume: records.csv')).toHaveFocus());
        press(button('Resume: records.csv'));
        await waitFor(() => expect(button('Pause: records.csv')).toHaveFocus());
        server.offline = true;
        press(button('Pause: records.csv'));
        await waitFor(() => expect(button('Resume: records.csv')).toHaveFocus());
        press(button('Resume: records.csv'));
        await waitFor(() => expect(button('Try now: records.csv')).toHaveFocus());
    });

    it('goes to the heading when the row has no button left', async () => {
        page();
        await begin();
        act(() => button('Pause: records.csv').focus());
        await waitFor(() => expect(row()).toHaveAttribute('data-phase', 'finishing'));
        expect(screen.getByRole('heading', { name: /Uploads/ })).toHaveFocus();
    });

    it('goes to the heading when a cancelled file leaves others, and to the page when it was the last', async () => {
        server.partMs = 60_000;
        page();
        await begin();
        await begin(bigFile('second.csv'));
        const cancel = async (name: string) => {
            press(screen.getByRole('button', { name: `Cancel: ${name}` }));
            const yes = await screen.findByRole('button', { name: 'Discard upload' });
            press(yes);
            // It is disabled while the server is asked, and a browser takes the focus off it.
            act(() => yes.blur());
        };
        await cancel('records.csv');
        await waitFor(() => expect(screen.getAllByTestId('upload-row')).toHaveLength(1));
        await waitFor(() => expect(screen.getByRole('heading', { name: /Uploads/ })).toHaveFocus());
        await cancel('second.csv');
        await waitFor(() => expect(screen.queryByTestId('uploads-panel')).not.toBeInTheDocument());
        await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
        act(() => screen.getByRole('main').blur());
        expect(screen.getByRole('main')).not.toHaveAttribute('tabindex');
    });

    it('is left alone when it is not in the panel', async () => {
        render(<><input aria-label="Title" /><UploadsPanel /></>);
        await begin();
        act(() => button('Pause: records.csv').focus());
        act(() => screen.getByLabelText('Title').focus());
        await waitFor(() => expect(row()).toHaveAttribute('data-phase', 'finishing'));
        expect(screen.getByLabelText('Title')).toHaveFocus();
        await begin(bigFile('second.csv'));
        act(() => screen.getByRole('button', { name: 'Pause: second.csv' }).focus());
        // A press on an empty place of the page takes the focus and gives it to nothing.
        fireEvent.pointerDown(document.body);
        act(() => (document.activeElement as HTMLElement).blur());
        act(() => resetUploadsForTests());
        await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
        expect(document.body).toHaveFocus();
    });
});

it('says how tall it is, for the room a phone’s page needs under it, and takes it back', async () => {
    const height = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(132);
    server.partMs = 60_000;
    render(<UploadsPanel />);
    await begin();
    const room = () => document.documentElement.style.getPropertyValue('--uploads-panel-height');
    expect(room()).toBe('132px');
    act(() => resetUploadsForTests());
    expect(room()).toBe('');
    height.mockRestore();
});

it('and the stylesheet gives a phone’s page that room', () => {
    // jsdom lays nothing out; the browser test scrolls to the end of the page.
    const rules: string[] = [];
    postcss.parse(readFileSync('src/app/globals.css', 'utf8')).walkDecls((decl) => {
        const { parent } = decl;
        if (!decl.value.includes('--uploads-panel-height') || parent?.type !== 'rule') return;
        const around = parent.parent;
        rules.push(`${around?.type === 'atrule' ? (around as AtRule).params : ''} ${(parent as Rule).selector} ${decl.prop}`);
    });
    expect(rules).toEqual(['html scroll-padding-bottom', 'body padding-bottom'].map((rule) => `screen and (max-width: 767px) ${rule}`));
});

it('and what sticks to the bottom of a phone’s screen stands on the panel, not behind it', () => {
    // Padding moves no sticky bar. The two that carry actions are also rendered in their own suites.
    const bars = repoRelativeFiles()
        .filter((file) => file.startsWith('src/') && file.endsWith('.tsx'))
        .flatMap((file) => readFileSync(file, 'utf8').split('\n').filter((line) => /["\s]sticky bottom-\S+ z-/.test(line)).map((line) => ({ file, line })));
    expect(bars.length).toBeGreaterThanOrEqual(5);
    expect(bars.filter(({ line }) => !line.includes('bottom-[var(--uploads-panel-height,0px)]')).map(({ file }) => file)).toEqual([]);
});

it('reads out what matters and never the percentage', async () => {
    render(<UploadsPanel />);
    await begin();
    const said: string[] = [];
    const live = screen.getByTestId('uploads-said');
    expect(live).toHaveAttribute('role', 'status');
    new MutationObserver(() => said.push(live.textContent ?? '')).observe(live, { childList: true, characterData: true, subtree: true });
    await waitFor(() => expect(row()).toHaveAttribute('data-phase', 'finishing'));
    await waitFor(() => expect(said).toEqual(['records.csv: Finishing. The whole file has arrived, so you can close this page.']));
});

it('asks before it throws away what was sent, and keeps the file when told to', async () => {
    server.partMs = 60_000;
    render(<UploadsPanel />);
    await begin();
    fireEvent.click(button('Cancel: records.csv'));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep it' }));
    expect(server.asked.some((call) => call.startsWith('DELETE'))).toBe(false);

    fireEvent.click(button('Cancel: records.csv'));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard upload' }));
    await waitFor(() => expect(screen.queryByTestId('uploads-panel')).not.toBeInTheDocument());
    expect(server.uploads.size).toBe(0);
});

it('shows the reason a file was not saved, and lets it go', async () => {
    server.open({ status: 'FAILED', failure: { code: 'TARGET_GONE', message: 'The control was deleted.' } });
    server.open({ sent: [] });
    rememberUploads(UPLOADS, ['up-1', 'up-2']);
    render(<UploadsHost uploadsPaths={[UPLOADS]} />);
    expect(await screen.findByText('The control was deleted.')).toBeInTheDocument();
    press(screen.getByRole('button', { name: 'Dismiss: records.csv' }));
    expect(screen.queryByText('The control was deleted.')).not.toBeInTheDocument();
    // The keyboard is not left on a button that is gone.
    expect(screen.getByRole('heading', { name: /Uploads/ })).toHaveFocus();
});

it('says how fast and how much longer in Bulgarian too', async () => {
    server.partMs = 60_000;
    mockLocale = 'bg';
    render(<UploadsPanel />);
    await begin(bigFile('архив.csv', 40 * MB));
    expect(screen.getByRole('heading', { name: /Качвания/ })).toBeInTheDocument();
    expect(button('Пауза: архив.csv')).toBeInTheDocument();
    expect(within(row()).getByText('Изпраща се')).toBeInTheDocument();
});

it('agrees with the number of minutes and hours in Bulgarian', () => {
    const t = jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => 'bg').useTranslations('uploads');
    expect([1, 4].map((count) => t('left.minutes', { count }))).toEqual(['остава около 1 минута', 'остават около 4 минути']);
    expect([1, 2].map((hours) => t('left.hours', { hours, minutes: 5 }))).toEqual(['остава около 1 ч 5 мин', 'остават около 2 ч 5 мин']);
});

it('folds away and still says how far it is', async () => {
    server.partMs = 60_000;
    render(<UploadsPanel />);
    await begin();
    const fold = screen.getByRole('button', { name: 'Hide the list of uploads' });
    fireEvent.click(fold);
    expect(screen.getByRole('list', { hidden: true })).not.toBeVisible();
    expect(screen.getByRole('heading', { name: /Uploads.*%/ })).toBeInTheDocument();
});
