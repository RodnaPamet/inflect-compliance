/**
 * The workspace owner's module records on the Modules page (Inflect Business
 * P12.3c): an open export offers a file per kind and saves only a complete
 * one; a closed window says so; a module not held is not shown.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));

const reads: Record<string, { data: unknown; error: unknown; isLoading: boolean; mutate: jest.Mock }> = {};
const read = (path: string) => {
    reads[path] ??= { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() };
    return reads[path];
};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (path: string) => read(path) }));
// The dialog of a member's access closes by the router where it is a page's own.
jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useRouter: () => ({ back: jest.fn(), push: jest.fn(), refresh: jest.fn() }) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({ tenantSlug: 'acme' }),
}));

import { ModuleRecordsSection } from '@/app/t/[tenantSlug]/(app)/admin/modules/ModuleRecordsSection';
import { EXPORT_KIND_LABEL_KEY, collectModuleExport, collectWholeModuleExport } from '@/app/t/[tenantSlug]/(app)/admin/modules/module-export-file';
import { ERP_EXPORT_KINDS, ERP_EXPORT_NEEDS } from '@/lib/modules/erp/exports';
import { PM_EXPORT_KINDS } from '@/lib/modules/pm/exports';
import bg from '../../messages/bg.json';
import en from '../../messages/en.json';

const records = en.admin.modules.records;
const NOT_GRANTED = (module: string) => ({ module, open: false, reason: 'MODULE_EXPORT_NOT_GRANTED' });

/** An open export withholds nothing unless a test says so. */
const whole = (status: object) => ('open' in status && status.open ? { withheld: [], ownAccess: null, ...status } : status);

function setStatuses(crm: object, erp: object = NOT_GRANTED('ERP'), pm: object = { module: 'PM', open: false, reason: 'MODULE_EXPORT_NOT_RELEASED' }) {
    read('/admin/module-exports/CRM').data = whole(crm);
    read('/admin/module-exports/ERP').data = whole(erp);
    read('/admin/module-exports/PM').data = whole(pm);
}

const createObjectURL = jest.fn(() => 'blob:export');
const revokeObjectURL = jest.fn();

beforeEach(() => {
    for (const k of Object.keys(reads)) delete reads[k];
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
});
afterEach(() => {
    mockLocale = 'en';
    delete (globalThis as { fetch?: unknown }).fetch;
});

it('renders nothing where no module can be exported', () => {
    setStatuses(NOT_GRANTED('CRM'));
    const { container } = render(<ModuleRecordsSection />);
    expect(container).toBeEmptyDOMElement();
});

it('an open export offers a file per kind, with the plan’s phase', () => {
    setStatuses({ module: 'CRM', open: true, phase: 'SUSPENDED', contract: 'inflect-crm-export/1', kinds: ['accounts', 'leads'] });
    render(<ModuleRecordsSection />);
    expect(screen.getByText(records.title)).toBeInTheDocument();
    expect(screen.getByText(records.phase.SUSPENDED)).toBeInTheDocument();
    expect(screen.getByTestId('module-export-CRM-accounts')).toHaveTextContent(records.kind.accounts);
    expect(screen.getByTestId('module-export-CRM-leads')).toHaveTextContent(records.kind.leads);
    expect(screen.queryByTestId('module-export-ERP')).toBeNull();
    expect(screen.queryByTestId('module-export-PM')).toBeNull();
});

it('in the exit window, says until when the records can be taken away', () => {
    setStatuses(
        { module: 'CRM', open: true, phase: 'ENDED_EXIT_WINDOW', until: '2027-01-26T05:11:00.000Z', contract: 'inflect-crm-export/1', kinds: ['accounts'] },
        { module: 'ERP', open: true, phase: 'ACTIVE', contract: null, kinds: [] },
    );
    render(<ModuleRecordsSection />);
    expect(screen.getByTestId('module-export-until-CRM')).toHaveTextContent('You can take these records away until 26 Jan 2027.');
    expect(screen.queryByTestId('module-export-until-ERP')).toBeNull();
});

it('a closed exit window says so, with nothing to download', () => {
    setStatuses({ module: 'CRM', open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED' });
    render(<ModuleRecordsSection />);
    expect(screen.getByTestId('module-export-closed-CRM')).toHaveTextContent(records.windowClosed);
    expect(screen.queryByRole('button')).toBeNull();
});

it('an open module with no exporter says it has nothing yet', () => {
    setStatuses(NOT_GRANTED('CRM'), { module: 'ERP', open: true, phase: 'ACTIVE', contract: null, kinds: [] });
    render(<ModuleRecordsSection />);
    expect(screen.getByTestId('module-export-nothing-ERP')).toHaveTextContent(records.nothingYet);
});

it('a download reads every page, then saves one file', async () => {
    setStatuses({ module: 'CRM', open: true, phase: 'ENDED_EXIT_WINDOW', contract: 'inflect-crm-export/1', kinds: ['accounts'] });
    const urls: string[] = [];
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
        urls.push(url);
        const last = urls.length === 2;
        return {
            ok: true,
            status: 200,
            json: async () => ({
                contract: 'inflect-crm-export/1',
                module: 'CRM',
                kind: 'accounts',
                phase: 'ENDED_EXIT_WINDOW',
                exportedAt: '2026-12-19T10:00:00.000Z',
                rows: last ? [{ id: 'a3' }] : [{ id: 'a1' }, { id: 'a2' }],
                nextCursor: last ? null : 'cur 1',
            }),
        };
    });
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ModuleRecordsSection />);
    fireEvent.click(screen.getByTestId('module-export-CRM-accounts'));
    await waitFor(() => expect(screen.getByTestId('module-export-done-CRM')).toBeInTheDocument());
    expect(urls).toEqual([
        '/api/t/acme/admin/module-exports/CRM?kind=accounts',
        '/api/t/acme/admin/module-exports/CRM?kind=accounts&cursor=cur%201',
    ]);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
    const text = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(blob);
    });
    const file = JSON.parse(text);
    expect(file).toMatchObject({ module: 'CRM', kind: 'accounts', rowCount: 3 });
    expect(file.rows.map((r: { id: string }) => r.id)).toEqual(['a1', 'a2', 'a3']);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
});

describe('a download that meets trouble', () => {
    const body = { contract: 'inflect-crm-export/1', module: 'CRM', kind: 'accounts', phase: 'ACTIVE', exportedAt: '2026-12-19T10:00:00.000Z', rows: [{ id: 'a1' }], nextCursor: null };
    const start = () => {
        setStatuses({ module: 'CRM', open: true, phase: 'ACTIVE', contract: 'inflect-crm-export/1', kinds: ['accounts'] });
        render(<ModuleRecordsSection />);
        fireEvent.click(screen.getByTestId('module-export-CRM-accounts'));
    };

    it('says that the server does not answer, and goes on by itself', async () => {
        jest.useFakeTimers();
        try {
            let asked = 0;
            (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => {
                asked += 1;
                if (asked === 1) throw new TypeError('Failed to fetch');
                return { ok: true, status: 200, json: async () => body };
            });
            const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
            start();
            await act(async () => void (await jest.advanceTimersByTimeAsync(100)));
            expect(screen.getByTestId('module-export-running-CRM')).toHaveTextContent(records.unanswered);
            await act(async () => void (await jest.advanceTimersByTimeAsync(6_000)));
            expect(screen.getByTestId('module-export-done-CRM')).toHaveTextContent('1 record in one file.');
            // The file keeps its address for a while: a browser may still be writing it.
            expect(revokeObjectURL).not.toHaveBeenCalled();
            await act(async () => void (await jest.advanceTimersByTimeAsync(60_000)));
            expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');
            click.mockRestore();
        } finally {
            jest.useRealTimers();
        }
    });

    it('says so when the browser could not keep the records, and saves nothing', async () => {
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => body }));
        const lost = jest.spyOn(FileReader.prototype, 'readAsArrayBuffer').mockImplementation(function (this: FileReader) {
            setTimeout(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>), 0);
        });
        start();
        expect(await screen.findByTestId('module-export-failed-CRM')).toHaveTextContent(records.diskFull);
        expect(createObjectURL).not.toHaveBeenCalled();
        lost.mockRestore();
    });
});

it('a refusal part way saves nothing and shows the server’s reason', async () => {
    setStatuses({ module: 'CRM', open: true, phase: 'ENDED_EXIT_WINDOW', contract: 'inflect-crm-export/1', kinds: ['accounts'] });
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: { message: 'This module’s records cannot be exported now.' } }),
    }));
    render(<ModuleRecordsSection />);
    fireEvent.click(screen.getByTestId('module-export-CRM-accounts'));
    expect(await screen.findByTestId('module-export-failed-CRM')).toHaveTextContent(
        'This module’s records cannot be exported now.',
    );
    expect(createObjectURL).not.toHaveBeenCalled();
});

it('a failed status read offers a retry of the failed read', () => {
    setStatuses(NOT_GRANTED('CRM'));
    read('/admin/module-exports/ERP').data = undefined;
    read('/admin/module-exports/ERP').error = new Error('boom');
    render(<ModuleRecordsSection />);
    fireEvent.click(screen.getByTestId('module-records-retry'));
    expect(read('/admin/module-exports/ERP').mutate).toHaveBeenCalledTimes(1);
    expect(read('/admin/module-exports/CRM').mutate).not.toHaveBeenCalled();
});

describe('a module with many kinds (Islestone module 8.3a)', () => {
    const kinds = ['teams', 'projects', 'items', 'comments', 'pages', 'files', 'goals', 'labels', 'views'];
    const open = { module: 'PM', open: true, phase: 'NOT_GOVERNED', contract: 'inflect-pm-export/1', kinds };
    const page = (kind: string, rows: unknown[]) => ({ contract: open.contract, module: 'PM', kind, phase: open.phase, exportedAt: '2027-03-01T10:00:00.000Z', rows, nextCursor: null });
    const textOf = (blob: Blob) =>
        new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsText(blob);
        });

    it('offers a list with everything first, and saves every kind as one file of lines', async () => {
        setStatuses(NOT_GRANTED('CRM'), NOT_GRANTED('ERP'), open);
        const asked: string[] = [];
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
            const kind = new URL(url, 'http://x').searchParams.get('kind')!;
            asked.push(kind);
            return { ok: true, status: 200, json: async () => page(kind, kind === 'items' ? [{ id: 'i1' }, { id: 'i2' }] : [{ id: `${kind}-1` }]) };
        });
        const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        render(<ModuleRecordsSection />);
        // One button and a list, not nine buttons.
        expect(screen.getAllByRole('button')).toHaveLength(1);
        expect(screen.getByRole('combobox', { name: records.chooseLabel })).toHaveTextContent(records.everything);
        fireEvent.click(screen.getByTestId('module-export-PM-download'));
        expect(await screen.findByTestId('module-export-done-PM')).toHaveTextContent('Everything is in one file: 10 records.');
        expect(asked).toEqual(kinds);
        const lines = (await textOf((createObjectURL.mock.calls[0] as unknown as [Blob])[0])).trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(lines[0]).toEqual({ contract: open.contract, module: 'PM', exportedAt: '2027-03-01T10:00:00.000Z', readUntil: '2027-03-01T10:00:00.000Z', rowCount: 10, kinds });
        expect(lines.slice(1).filter((line) => line.kind === 'items')).toEqual([{ kind: 'items', record: { id: 'i1' } }, { kind: 'items', record: { id: 'i2' } }]);
        expect(lines).toHaveLength(11);
        click.mockRestore();
    });

    it('a refusal at any kind saves nothing', async () => {
        const answers = (kind: string) => (kind === 'items' ? ({ ok: false, status: 409, json: async () => ({ error: { message: 'Closed.' } }) } as Response) : ({ ok: true, status: 200, json: async () => page(kind, [{ id: kind }]) } as Response));
        const read = await collectWholeModuleExport({ module: 'PM', kinds, withheld: [] }, async (kind) => answers(kind));
        expect(read).toEqual({ ok: false, kind: 'REFUSED', body: { error: { message: 'Closed.' } } });
    });

    it('waits out the read limit and asks for the same page again, and gives up after five waits', async () => {
        const waited: number[] = [];
        const wait = async (seconds: number) => void waited.push(seconds);
        const limited = (after: string | null) => ({ ok: false, status: 429, headers: new Headers(after === null ? {} : { 'Retry-After': after }), json: async () => ({}) }) as Response;
        const answers = [limited('7'), limited(null), limited('4000'), { ok: true, status: 200, json: async () => page('items', [{ id: 'i1' }]) } as Response];
        const cursors: (string | null)[] = [];
        const read = await collectModuleExport('PM', 'items', async (cursor) => {
            cursors.push(cursor);
            return answers.shift()!;
        }, undefined, { wait });
        expect(read).toMatchObject({ ok: true, file: { rowCount: 1 } });
        expect(waited).toEqual([7, 10, 90]);
        expect(cursors).toEqual([null, null, null, null]);
        expect(await collectModuleExport('PM', 'items', async () => limited('1'), undefined, { wait })).toMatchObject({ ok: false, kind: 'REFUSED' });
        expect(waited).toHaveLength(8);
    });

    it('names every kind Islestone and ERP export, in both languages', () => {
        const bg = jest.requireActual<typeof en>('../../messages/bg.json').admin.modules.records.kind as Record<string, string>;
        for (const kind of [...PM_EXPORT_KINDS, ...ERP_EXPORT_KINDS]) {
            const key = EXPORT_KIND_LABEL_KEY[kind];
            expect({ kind, en: typeof (records.kind as Record<string, string>)[key!], bg: typeof bg[key!] }).toEqual({ kind, en: 'string', bg: 'string' });
        }
    });
});

/** The files a module's records name, to be taken away one by one (Islestone module 8.1b). */
describe('the files among the records', () => {
    const URL_OF = '/api/t/acme/admin/module-exports/PM';
    const row = (id: string, storedFile: Record<string, unknown>) => ({ id, parent: 'WORK_ITEM', storedFile: { byteCount: '2048', check: 'CLEAN', allowedAt: null, ...storedFile } });
    const page = (rows: unknown[], nextCursor: string | null) => ({ contract: 'inflect-pm-export/1', module: 'PM', kind: 'files', phase: 'ENDED_EXIT_WINDOW', exportedAt: '2026-12-27T10:00:00.000Z', rows, nextCursor });
    const answers = (...pages: Array<{ status?: number; body: unknown }>) => {
        const urls: string[] = [];
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
            const { status = 200, body } = pages[Math.min(urls.length, pages.length - 1)]!;
            urls.push(url);
            return { ok: status < 400, status, json: async () => body, headers: new Headers() };
        });
        return urls;
    };
    const open = (filesKind: string | null) => setStatuses(NOT_GRANTED('CRM'), NOT_GRANTED('ERP'), { module: 'PM', open: true, phase: 'ENDED_EXIT_WINDOW', contract: 'inflect-pm-export/1', kinds: PM_EXPORT_KINDS, filesKind });

    it.each([['en', en], ['bg', bg]] as const)('lists them a page at a time, each with a link to its bytes where it may be served (%s)', async (lang, words) => {
        mockLocale = lang;
        const t = words.admin.modules.records;
        const urls = answers(
            { body: page([row('f1', { fileName: 'Plan & budget.pdf' }), row('f2', { fileName: 'waiting.zip', check: 'PENDING' }), row('f3', { fileName: 'held.exe', check: 'QUARANTINED' })], 'f3') },
            { body: page([row('f 4', { fileName: 'allowed.exe', check: 'QUARANTINED', allowedAt: '2026-12-01T10:00:00.000Z' })], null) },
        );
        open('files');
        const { container } = render(<ModuleRecordsSection />);
        const show = screen.getByRole('button', { name: t.filesShow });
        expect(show).toHaveAttribute('aria-expanded', 'false');
        expect(urls).toEqual([]);
        fireEvent.click(show);

        const list = await screen.findByRole('list', { name: t.filesLabel.replace('{module}', t.module.PM) });
        expect(within(list).getAllByRole('listitem')).toHaveLength(3);
        const link = (name: string) => within(list).queryByRole('link', { name: t.filesDownloadNamed.replace('{name}', name) });
        expect(link('Plan & budget.pdf')).toHaveAttribute('href', `${URL_OF}?file=f1`);
        expect(link('waiting.zip')).toBeNull();
        expect(link('held.exe')).toBeNull();
        expect(within(list).getByText(new RegExp(t.filesChecking))).toBeInTheDocument();
        expect(within(list).getByText(new RegExp(t.filesHeld))).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: t.filesMore }));
        await waitFor(() => expect(link('allowed.exe')).toHaveAttribute('href', `${URL_OF}?file=f%204`));
        expect(urls).toEqual([`${URL_OF}?kind=files`, `${URL_OF}?kind=files&cursor=f3`]);
        expect(screen.queryByRole('button', { name: t.filesMore })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();

        fireEvent.click(screen.getByRole('button', { name: t.filesHide }));
        expect(screen.queryByTestId('module-export-files')).toBeNull();
    });

    it('says so when there are none, and offers a refused page again', async () => {
        const t = records;
        const urls = answers({ status: 409, body: { error: { message: 'This module’s records cannot be exported now.' } } }, { body: page([], null) });
        open('files');
        render(<ModuleRecordsSection />);
        fireEvent.click(screen.getByRole('button', { name: t.filesShow }));
        expect(await screen.findByText('This module’s records cannot be exported now.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: t.retry }));
        expect(await screen.findByText(t.filesNone)).toBeInTheDocument();
        expect(urls).toHaveLength(2);
    });

    it('are not offered by a module, or a deployment, that keeps none', () => {
        open(null);
        render(<ModuleRecordsSection />);
        expect(screen.queryByRole('button', { name: records.filesShow })).toBeNull();
    });
});

/** The records no role shows, an owner's included (#6956). */
describe('the records that need more access', () => {
    const withheld = Object.entries(ERP_EXPORT_NEEDS).map(([kind, needs]) => ({ kind, needs }));
    const OWN = { membershipId: 'm-1', email: 'owner@example.test', held: [] as string[] };
    const open = (more: object) => setStatuses(NOT_GRANTED('CRM'), { module: 'ERP', open: true, phase: 'ENDED_EXIT_WINDOW', contract: 'inflect-erp-export/2', kinds: ERP_EXPORT_KINDS, filesKind: null, ...more });

    it.each([['en', en], ['bg', bg]] as const)('are named with what each needs, and cannot be chosen (%s)', async (lang, words) => {
        mockLocale = lang;
        const t = words.admin.modules.records;
        const actions = words.admin.roles.actions;
        open({ withheld, ownAccess: OWN });
        const { container } = render(<ModuleRecordsSection />);
        const notice = screen.getByTestId('module-export-withheld');
        expect(within(notice).getAllByRole('listitem')).toHaveLength(withheld.length);
        expect(notice).toHaveTextContent(t.withheldOwn);
        expect(notice).toHaveTextContent(t.withheldKind.replace('{kind}', t.kind.absence).replace('{access}', `${actions.payroll_view}, ${actions.medical_view}`));
        expect(notice).not.toHaveTextContent(t.kind.books);
        expect(await axe(container)).toHaveNoViolations();

        fireEvent.click(screen.getByRole('combobox', { name: t.chooseLabel }));
        const option = (name: string) => screen.getByRole('option', { name: new RegExp(`^${name}`) });
        await waitFor(() => expect(option(t.kind.bank)).toHaveAttribute('aria-disabled', 'true'));
        expect(option(t.kind.books)).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('are left out of the one file, which says so in its first line', async () => {
        open({ withheld, ownAccess: null });
        const asked: string[] = [];
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
            const kind = new URL(url, 'http://x').searchParams.get('kind')!;
            asked.push(kind);
            return { ok: true, status: 200, json: async () => ({ contract: 'inflect-erp-export/2', module: 'ERP', kind, phase: 'ENDED_EXIT_WINDOW', exportedAt: '2027-03-01T10:00:00.000Z', rows: [{ id: kind }], nextCursor: null }) };
        });
        const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        render(<ModuleRecordsSection />);
        // Somebody who may not give the access is told whom to ask, and offered no button for it.
        expect(screen.getByTestId('module-export-withheld')).toHaveTextContent(records.withheldAsk);
        expect(screen.queryByTestId('module-export-own-access')).toBeNull();
        const kinds = ERP_EXPORT_KINDS.filter((kind) => !(kind in ERP_EXPORT_NEEDS));
        fireEvent.click(screen.getByTestId('module-export-ERP-download'));
        expect(await screen.findByTestId('module-export-done-ERP')).toHaveTextContent(`In one file, without the records that need more access: ${kinds.length} records.`);
        expect(asked).toEqual(kinds);
        const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
        const text = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsText(blob);
        });
        expect(JSON.parse(text.slice(0, text.indexOf('\n')))).toMatchObject({ rowCount: kinds.length, kinds, withheld: withheld.map((w) => w.kind) });
        click.mockRestore();
    });

    it('an owner gives themselves the access here, and the export is read again', async () => {
        open({ withheld, ownAccess: OWN });
        const sent: [string, string][] = [];
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string, init: { body: string }) => {
            sent.push([url, init.body]);
            return { ok: true, status: 200, json: async () => ({ restrictedAccess: ['erp.payroll_view'] }) };
        });
        render(<ModuleRecordsSection />);
        fireEvent.click(screen.getByTestId('module-export-own-access'));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('checkbox', { name: en.admin.roles.actions.payroll_view }));
        fireEvent.click(within(dialog).getByRole('button', { name: en.admin.members.save }));
        await waitFor(() => expect(read('/admin/module-exports/ERP').mutate).toHaveBeenCalledTimes(1));
        expect(sent).toEqual([['/api/t/acme/admin/members/m-1/restricted-access', JSON.stringify({ keys: ['erp.payroll_view'] })]]);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('once the window has closed, the access that was given for it can still be taken back', () => {
        setStatuses(NOT_GRANTED('CRM'), { module: 'ERP', open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED', ownAccess: { ...OWN, held: ['erp.payroll_view'] } });
        render(<ModuleRecordsSection />);
        expect(screen.getByText(records.accessKept)).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('module-export-own-access'));
        expect(within(screen.getByRole('dialog')).getByRole('checkbox', { name: en.admin.roles.actions.payroll_view })).toBeChecked();
    });

    it('offers it as well where the module itself was taken from the organization, and says so once nothing is left', async () => {
        const closed = NOT_GRANTED('ERP');
        setStatuses(NOT_GRANTED('CRM'), { ...closed, ownAccess: { ...OWN, held: ['erp.payroll_view'] } });
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ restrictedAccess: [] }) }));
        const { rerender } = render(<ModuleRecordsSection />);
        fireEvent.click(screen.getByTestId('module-export-own-access'));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('checkbox', { name: en.admin.roles.actions.payroll_view }));
        fireEvent.click(within(dialog).getByRole('button', { name: en.admin.members.save }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        // The server's next answer: nothing is held any more, and the button is gone.
        setStatuses(NOT_GRANTED('CRM'), closed);
        act(() => (document.activeElement as HTMLElement | null)?.blur());
        rerender(<ModuleRecordsSection />);
        expect(screen.queryByTestId('module-export-own-access')).toBeNull();
        expect(screen.getByTestId('module-export-access-gone-ERP')).toHaveTextContent(records.accessTakenBack);
        expect(screen.getByTestId('module-export-access-gone-ERP')).toHaveFocus();
    });

    it('with every access held, nothing is withheld, and what was given can be taken back', () => {
        open({ withheld: [], ownAccess: { ...OWN, held: ['erp.payroll_view'] } });
        render(<ModuleRecordsSection />);
        expect(screen.queryByTestId('module-export-withheld')).toBeNull();
        expect(screen.getByTestId('module-export-own-access')).toHaveTextContent(records.withheldChange);
    });
});
