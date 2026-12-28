/**
 * A PM project's status reports (Islestone module 7.4b), rendered, in English and
 * in Bulgarian:
 *
 *   1. The project's reports: what it reports on, the next period, every report with
 *      its state; a filed one and a draft on their pages; no accessibility violation.
 *   2. Who may not write is offered nothing to write with.
 *   3. A draft saves what the person changed, on the version they changed it on; what
 *      somebody else saved meanwhile is a conflict they decide; filing saves first.
 *   4. A definition is set up and a draft started; a refusal stays in the dialog.
 *   5. Sending and the schedule (7.4c): what the card, the dialog, the question before a
 *      filing and a filed report say, open and closed, and what an older release answers.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

type Locale = 'en' | 'bg';
let mockLocale: Locale = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/PLT/status/reports',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import { reportFactsOf } from '@/app-layer/domain/pm/status/report-content';
import { StatusReportView } from '@/components/pm/status/reports/StatusReportView';
import { StatusReportsView } from '@/components/pm/status/reports/StatusReportsView';
import { STATUS_REPORT_SECTIONS, type StatusReportData, type StatusReportDefinitionData, type StatusReportListRow, type StatusReportPage, type StatusReportWillSend } from '@/lib/pm/status/report-types';
import { TooltipProvider } from '@inflect/ui/components/ui/tooltip';

import { statusFacts } from '../helpers/pm-status-facts';

const API = '/api/t/acme/pm';
const PROJECT = { id: 'p1', key: 'PLT', name: 'Platform', archived: false };
const PERIOD = { from: '2031-03-10', to: '2031-03-16' };
const DRAFT: StatusReportData = {
    id: 'r2',
    projectId: 'p1',
    projectKey: 'PLT',
    projectArchived: false,
    definitionId: 'd1',
    name: 'Steering report',
    period: PERIOD,
    revision: 1,
    state: 'DRAFT',
    sections: STATUS_REPORT_SECTIONS.map((key) => ({ key, text: key === 'SUMMARY' ? 'All is well.\nBilling waits.' : null })),
    facts: reportFactsOf(statusFacts(), STATUS_REPORT_SECTIONS),
    factsReadAt: '2031-03-17T09:00:00.000Z',
    figuresOutOfDate: false,
    version: 3,
    createdBy: 'Ana',
    startedByItself: false,
    createdAt: '2031-03-17T09:00:00.000Z',
    filedBy: null,
    filedAt: null,
    contentHash: null,
    corrects: null,
    correction: null,
    willSend: null,
    sent: null,
};
const FILED: StatusReportData = { ...DRAFT, id: 'r1', state: 'FILED', filedBy: 'Boris', filedAt: '2031-03-17T10:00:00.000Z', contentHash: 'c'.repeat(64) };
const REPLACED: StatusReportData = { ...FILED, id: 'r0', state: 'REPLACED', correction: { id: 'r1', revision: 2, filed: true } };
const DEFINITION: StatusReportDefinitionData = {
    id: 'd1',
    projectId: 'p1',
    name: 'Steering report',
    frequency: 'WEEKLY',
    sections: ['SUMMARY', 'DONE'],
    owner: { userId: 'u-boris', name: 'Boris' },
    recipientList: null,
    autoDraft: false,
    autoDraftHeld: null,
    archived: false,
    version: 4,
    next: { from: '2031-03-17', to: '2031-03-23' },
    createdAt: '2031-03-01T09:00:00.000Z',
    updatedAt: '2031-03-01T09:00:00.000Z',
};
const row = (r: StatusReportData): StatusReportListRow => ({ id: r.id, definitionId: r.definitionId, name: r.name, period: r.period, revision: r.revision, state: r.state, createdAt: r.createdAt, filedAt: r.filedAt, by: r.filedBy ?? r.createdBy, startedByItself: r.startedByItself });
const LIST: StatusReportPage = { reports: [row(DRAFT), row({ ...FILED, revision: 2 }), row(REPLACED)], timeZone: 'Europe/Sofia', nextCursor: null };

let calls: Array<{ method: string; url: string; body: unknown; ifMatch: string | null }> = [];
type Answer = [number, unknown];
/** `fetch`: each "METHOD url" answers its [status, body], or what a function says at that moment. */
function answers(table: Record<string, Answer | (() => Answer)>) {
    calls = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const found = table[`${method} ${url}`] ?? [404, { error: { code: 'NOT_FOUND', message: 'none' } }];
        const [status, body] = typeof found === 'function' ? found() : found;
        const text = body === undefined ? '' : JSON.stringify(body);
        return { ok: status < 400, status, url, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
}
const writes = () => calls.filter((c) => c.method !== 'GET');
const refusal = (status: number, message: string, details: Record<string, unknown>): Answer => [status, { error: { code: 'CONFLICT', message, details } }];

const wrap = (children: React.ReactNode) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TooltipProvider>{children}</TooltipProvider>
        </SWRConfig>,
    );
const MEMBERS = [
    { id: 'u-ana', name: 'Ana', email: 'ana@example.com' },
    { id: 'u-boris', name: 'Boris', email: 'boris@example.com' },
];
async function openList({ canWrite = true, project = PROJECT, definition = DEFINITION, sending = false, table = {} }: { canWrite?: boolean; project?: typeof PROJECT; definition?: StatusReportDefinitionData; sending?: boolean; table?: Parameters<typeof answers>[0] } = {}) {
    answers({ [`GET ${API}/projects/p1/status-report-definitions`]: [200, { definitions: [definition, { ...DEFINITION, id: 'd2', name: 'Old report', owner: null, archived: true }], today: '2031-03-19', sending }], [`GET ${API}/projects/p1/status-reports`]: [200, LIST], [`GET ${API}/members`]: [200, MEMBERS], ...table });
    const page = wrap(<StatusReportsView project={project} viewerId="u-ana" canWrite={canWrite} />);
    await screen.findAllByTestId('pm-status-report-row');
    return page;
}
async function openReport(report: StatusReportData, { canWrite = true, table = {} }: { canWrite?: boolean; table?: Parameters<typeof answers>[0] } = {}) {
    answers({ [`GET ${API}/status-reports/${report.id}`]: [200, report], ...table });
    const page = wrap(<StatusReportView reportId={report.id} project={PROJECT} canWrite={canWrite} />);
    await screen.findByTestId('pm-status-report-about');
    return page;
}
const click = (name: string | RegExp, within_: Pick<typeof screen, 'getByRole'> = screen) => act(async () => void fireEvent.click(within_.getByRole('button', { name })));
const PLACEHOLDERS = /statusReports|projectStatus|\{\w+|undefined|NaN|Invalid/;

beforeEach(() => {
    mockLocale = 'en';
    mockPush.mockReset();
    for (const say of Object.values(mockToast)) say.mockReset();
});

describe.each([
    ['en', { list: 'Status reports', states: ['Draft', 'Filed', 'Replaced'], next: 'Next period', raised: 'At risk', asOf: 'As of', hidden: '2 items in other projects', text: 'Text for “Risks”', nothing: 'Nothing was written here', frozen: 'does not change any more', replaced: 'A corrected report replaced this one', open: 'Open revision 2', pdf: 'Download PDF' }],
    ['bg', { list: 'Отчети за състоянието', states: ['Чернова', 'Приключен', 'Заменен'], next: 'Следващ период', raised: 'Има риск', asOf: 'Към', hidden: '2 елемента в други проекти', text: 'Текст към „Рискове“', nothing: 'Тук не е написано нищо', frozen: 'вече не се променя', replaced: 'Този отчет е заменен с поправен', open: 'Отвори редакция 2', pdf: 'Изтегли PDF' }],
] as const)('status reports in %s', (locale, copy) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it("the project's page: what it reports on and every report with its state", async () => {
        const { container } = await openList();
        expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(copy.list);
        const rows = screen.getAllByTestId('pm-status-report-row');
        expect(rows.map((r) => copy.states.find((s) => r.textContent!.endsWith(s)))).toEqual([...copy.states]);
        expect(rows.map((r) => within(r).getByRole('link').getAttribute('href'))).toEqual(['r2', 'r1', 'r0'].map((id) => `/t/acme/pm/projects/PLT/status/reports/${id}`));
        const [live, archived] = screen.getAllByTestId('pm-status-report-definition');
        expect(live!.textContent).toContain(copy.next);
        expect(archived!.textContent).not.toContain(copy.next);
        expect(container.textContent).not.toMatch(PLACEHOLDERS);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a filed report: its texts, its figures as of their day, its hash and its PDF, and no field', async () => {
        const { container } = await openReport(FILED);
        expect(container.textContent).toContain('All is well.\nBilling waits.');
        expect(container.textContent).toContain(copy.frozen);
        expect(screen.getByTestId('pm-status-report-hash').textContent).toBe('c'.repeat(64));
        expect(screen.getByRole('link', { name: copy.pdf })).toHaveAttribute('href', `${API}/status-reports/r1/pdf`);
        const blocked = screen.getByTestId('pm-report-section-BLOCKED');
        expect(blocked.textContent).toContain(copy.asOf);
        expect(blocked.textContent).toContain(copy.hidden);
        expect(within(blocked).getByRole('link', { name: 'PLT-4 Contract' })).toHaveAttribute('href', '/t/acme/pm/work-items/PLT-4');
        expect(screen.getByTestId('pm-report-section-RISKS').textContent).toContain(copy.raised);
        expect(screen.getByTestId('pm-report-section-NEXT').textContent).toContain(copy.nothing);
        expect(screen.getByTestId('pm-report-figure-openNow').textContent).toBe('7');
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(container.textContent).not.toMatch(PLACEHOLDERS);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a replaced one says so and leads to the one that stands', async () => {
        const { container } = await openReport(REPLACED);
        expect(container.textContent).toContain(copy.replaced);
        expect(screen.getByRole('link', { name: copy.open })).toHaveAttribute('href', '/t/acme/pm/projects/PLT/status/reports/r1');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a draft has a field for the text of every section, by its name', async () => {
        const { container } = await openReport({ ...DRAFT, corrects: { id: 'r1', revision: 1, filed: true }, revision: 2, figuresOutOfDate: true });
        expect(screen.getAllByRole('textbox')).toHaveLength(STATUS_REPORT_SECTIONS.length);
        expect(screen.getByRole('textbox', { name: copy.text })).toHaveValue('');
        expect(container.textContent).not.toMatch(PLACEHOLDERS);
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('who may not write', () => {
    const offered = () => screen.queryAllByRole('button').map((b) => b.textContent);

    it('reads the list and the reports, and is offered nothing else', async () => {
        const list = await openList({ canWrite: false });
        expect(offered()).toEqual([]);
        expect(screen.getByText('You can read these reports. Whoever may edit the project writes and files them.')).toBeInTheDocument();
        list.unmount();
        const draft = await openReport(DRAFT, { canWrite: false });
        expect(offered()).toEqual([]);
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(draft.container.textContent).toContain('All is well.');
        draft.unmount();
        await openReport(FILED, { canWrite: false });
        expect(offered()).toEqual([]);
        expect(screen.getByRole('link', { name: 'Download PDF' })).toBeInTheDocument();
    });

    it("an archived project's page says why", async () => {
        await openList({ canWrite: false, project: { ...PROJECT, archived: true } });
        expect(screen.getByText('This project is archived, so its reports can be read and not changed.')).toBeInTheDocument();
    });

    it('a report that is not there says so', async () => {
        answers({});
        wrap(<StatusReportView reportId="gone" project={PROJECT} canWrite />);
        expect(await screen.findByRole('alert')).toHaveTextContent('This status report does not exist any more.');
    });
});

describe('writing a draft', () => {
    const PATH = `${API}/status-reports/r2`;
    const field = (section: string) => screen.getByRole('textbox', { name: `Text for “${section}”` });
    const type = (section: string, value: string) => act(async () => void fireEvent.change(field(section), { target: { value } }));
    const withText = (text: string, version: number): StatusReportData => ({ ...DRAFT, version, sections: DRAFT.sections.map((s) => (s.key === 'RISKS' ? { ...s, text } : s)) });

    it('saves only the sections that changed, on the version they were changed on', async () => {
        await openReport(DRAFT, { table: { [`PUT ${PATH}`]: [200, withText('The contract.', 4)] } });
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        await type('Risks', 'The contract.  ');
        expect(screen.getByText('There are changes you have not saved.')).toBeInTheDocument();
        await click('Save');
        expect(writes()).toEqual([{ method: 'PUT', url: PATH, body: { sections: [{ key: 'RISKS', text: 'The contract.' }] }, ifMatch: '"3"' }]);
        expect(mockToast.success).toHaveBeenCalledWith('The draft is saved.');
        expect(field('Risks')).toHaveValue('The contract.');
        expect(screen.queryByText('There are changes you have not saved.')).toBeNull();
    });

    it('somebody else saved meanwhile: nothing is overwritten unseen, and the person decides', async () => {
        let now = DRAFT;
        await openReport(DRAFT, {
            table: {
                [`GET ${PATH}`]: () => [200, now],
                [`PUT ${PATH}`]: () => (now.version === 3 ? [200, withText('x', 4)] : refusal(409, 'This was changed by someone else. Reload and try again.', { reason: 'VERSION_CONFLICT', currentVersion: now.version })),
            },
        });
        await type('Risks', 'Mine.');
        now = withText('Theirs.', 5);
        await click('Save');
        expect(await screen.findByText(/Somebody else changed this draft/)).toBeInTheDocument();
        expect(field('Risks')).toHaveValue('Mine.');
        // Again, on what is there now: they were told.
        await click('Save');
        expect(writes().map((c) => c.ifMatch)).toEqual(['"3"', '"5"']);
        await click('Load theirs');
        expect(field('Risks')).toHaveValue('Theirs.');
    });

    it('is filed after a question, with what was typed saved first', async () => {
        const saved = withText('The contract.', 4);
        const filed = { ...saved, state: 'FILED' as const, version: 5, filedAt: '2031-03-17T10:00:00.000Z', filedBy: 'Ana', contentHash: 'd'.repeat(64) };
        await openReport(DRAFT, { table: { [`PUT ${PATH}`]: [200, saved], [`POST ${PATH}/file`]: [200, filed] } });
        await type('Risks', 'The contract.');
        await click('File the report');
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('It becomes read-only for everyone.');
        expect(writes()).toEqual([]);
        await click('File', within(dialog));
        await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
        expect(writes().map((c) => [c.method, c.url, c.ifMatch])).toEqual([['PUT', PATH, '"3"'], ['POST', `${PATH}/file`, '"4"']]);
        expect(screen.getByTestId('pm-status-report-hash')).toBeInTheDocument();
    });

    it('is not filed with figures of an earlier day, and reading them again keeps the text', async () => {
        const fresh = { ...DRAFT, version: 4 };
        await openReport({ ...DRAFT, figuresOutOfDate: true }, { table: { [`POST ${PATH}/figures`]: [200, fresh] } });
        expect(screen.getByRole('button', { name: 'File the report' })).toBeDisabled();
        await type('Risks', 'Mine.');
        await click('Update the figures');
        expect(writes()).toEqual([{ method: 'POST', url: `${PATH}/figures`, body: undefined, ifMatch: '"3"' }]);
        expect(screen.getByRole('button', { name: 'File the report' })).toBeEnabled();
        expect(field('Risks')).toHaveValue('Mine.');
    });

    it('is discarded after a question, and a filed one corrected', async () => {
        const draft = await openReport(DRAFT, { table: { [`DELETE ${PATH}`]: [204, undefined] } });
        await click('Discard the draft');
        await click('Discard', within(await screen.findByRole('dialog')));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/projects/PLT/status/reports'));
        draft.unmount();
        await openReport(FILED, { table: { [`POST ${API}/status-reports/r1/correct`]: [201, { ...DRAFT, id: 'r3' }] } });
        await click('Correct');
        await click('Start the correction', within(await screen.findByRole('dialog')));
        await waitFor(() => expect(mockPush).toHaveBeenLastCalledWith('/t/acme/pm/projects/PLT/status/reports/r3'));
    });

    it('a refusal is said in the server’s words', async () => {
        await openReport(DRAFT, { table: { [`POST ${PATH}/figures`]: refusal(409, 'This report is filed and cannot be changed. Correct it instead.', { reason: 'REPORT_FILED' }) } });
        await click('Update the figures');
        expect(mockToast.error).toHaveBeenCalledWith('This report is filed and cannot be changed. Correct it instead.');
    });
});

describe('what a project reports on', () => {
    const DEFINITIONS = `${API}/projects/p1/status-report-definitions`;

    it('is set up in a dialog that has no accessibility violation, and keeps what was typed when refused', async () => {
        let taken = true;
        await openList({ table: { [`POST ${DEFINITIONS}`]: () => (taken ? refusal(409, 'This project already has a status report with this name.', { reason: 'STATUS_REPORT_NAME_TAKEN' }) : [201, DEFINITION]) } });
        await click('New status report');
        const dialog = await screen.findByRole('dialog');
        await click('Create', within(dialog));
        expect(dialog.textContent).toContain('Give the status report a name.');
        expect(writes()).toEqual([]);
        fireEvent.change(within(dialog).getByRole('textbox', { name: /Name/ }), { target: { value: ' Monthly ' } });
        fireEvent.click(within(dialog).getByRole('radio', { name: 'Every month' }));
        for (const s of ['Risks', 'Moved out']) fireEvent.click(within(dialog).getByRole('checkbox', { name: s }));
        expect(await axe(dialog)).toHaveNoViolations();
        await click('Create', within(dialog));
        await waitFor(() => expect(dialog.textContent).toContain('This project already has a status report with this name.'));
        taken = false;
        await click('Create', within(dialog));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        // The person who sets it up is offered as its writer.
        expect(writes().at(-1)!.body).toEqual({ name: 'Monthly', frequency: 'MONTHLY', sections: STATUS_REPORT_SECTIONS.filter((s) => s !== 'RISKS' && s !== 'LEFT'), ownerUserId: 'u-ana' });
    });

    it('is changed on the version that was read, its writer named, and archived', async () => {
        await openList({ table: { [`PUT ${DEFINITIONS}/d1`]: [200, DEFINITION], [`POST ${DEFINITIONS}/d1/archive`]: [200, { ...DEFINITION, archived: true }] } });
        await click('Edit Steering report');
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('combobox', { name: 'Boris' })).toHaveAttribute('id', 'pm-status-report-writer');
        await click('Save', within(dialog));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(writes()).toEqual([{ method: 'PUT', url: `${DEFINITIONS}/d1`, body: { name: 'Steering report', frequency: 'WEEKLY', sections: ['SUMMARY', 'DONE'], ownerUserId: 'u-boris' }, ifMatch: '"4"' }]);
        await click('Archive Steering report');
        expect(writes().at(-1)).toMatchObject({ url: `${DEFINITIONS}/d1/archive`, body: { archived: true } });
    });

    it('a draft starts on the period it proposes and opens; a taken period is said in the dialog', async () => {
        let taken = true;
        await openList({ table: { [`POST ${API}/projects/p1/status-reports`]: () => (taken ? refusal(409, 'This period already has a draft.', { reason: 'REPORT_DRAFT_OPEN', reportId: 'r2' }) : [201, { ...DRAFT, id: 'r9' }]) } });
        await click('Start a draft of Steering report');
        const dialog = await screen.findByRole('dialog');
        expect(await axe(dialog)).toHaveNoViolations();
        await click('Start the draft', within(dialog));
        await waitFor(() => expect(dialog.textContent).toContain('This period already has a draft.'));
        taken = false;
        await click('Start the draft', within(dialog));
        await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/t/acme/pm/projects/PLT/status/reports/r9'));
        expect(writes().at(-1)!.body).toEqual({ definitionId: 'd1', from: '2031-03-17', to: '2031-03-23' });
    });

    it('a project with none says how to begin, and one page of reports leads to the next', async () => {
        answers({ [`GET ${DEFINITIONS}`]: [200, { definitions: [], today: '2031-03-19', sending: false }], [`GET ${API}/projects/p1/status-reports`]: [200, { reports: [], nextCursor: null }] });
        const none = wrap(<StatusReportsView project={PROJECT} viewerId="u-ana" canWrite />);
        expect(await screen.findByText('This project has no status report yet')).toBeInTheDocument();
        none.unmount();
        await openList({ table: { [`GET ${API}/projects/p1/status-reports`]: [200, { ...LIST, nextCursor: 'next/1' }], [`GET ${API}/projects/p1/status-reports?cursor=next%2F1`]: [200, { reports: [row({ ...FILED, id: 'r-old' })], nextCursor: null }] } });
        await click('Load more');
        expect(screen.getAllByTestId('pm-status-report-row')).toHaveLength(4);
        expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    });
});

const STEERING = { id: 'l1', name: 'Steering committee', archived: false };
const LISTS = `GET ${API}/recipient-lists?projectId=p1`;
/** The definition's card. */
const card = () => screen.getAllByTestId('pm-status-report-definition')[0]!;

describe.each([
    [
        'en',
        {
            to: 'the list “Steering committee”',
            archived: 'The list “Steering committee” is archived, so nobody is sent the reports.',
            nobody: 'Filed reports are sent to nobody.',
            itself: 'A draft starts by itself when a period has ended.',
            held: ['until somebody is named', 'Boris may no longer write', 'next draft starts by itself'],
            off: 'Nothing is sent and no draft starts by itself: this is switched off for the whole installation.',
            started: 'Draft started by itself on',
            sent: ['Sent', 'To 3 people on the list “Steering committee”', 'To 1 person on the list “Steering committee”', 'To nobody', 'On its way to the list “Steering committee”', 'It was not sent to the list “Steering committee”'],
            file: 'File the report',
            asks: ['3 people on the list “Steering committee” get a message about it.', '1 person on the list does not', 'Nobody gets a message about it, because the report has no recipient list.', 'the list “Steering committee” is archived', 'now or later'],
        },
    ],
    [
        'bg',
        {
            to: 'списъка „Steering committee“',
            archived: 'Списъкът „Steering committee“ е архивиран, затова отчетите не се изпращат на никого.',
            nobody: 'Приключените отчети не се изпращат на никого.',
            itself: 'Черновата започва сама, след като периодът изтече.',
            held: ['не е посочено кой пише отчета', 'Boris вече няма право', 'Следващата чернова ще започне сама'],
            off: 'Нищо не се изпраща и никоя чернова не започва сама: това е изключено за цялата инсталация.',
            started: 'Черновата е започнала сама на',
            sent: ['Изпратен', 'На 3 души от списъка „Steering committee“', 'На 1 човек от списъка „Steering committee“', 'На никого', 'Изпраща се до списъка „Steering committee“', 'Не беше изпратен до списъка „Steering committee“'],
            file: 'Приключи отчета',
            asks: ['3 души от списъка „Steering committee“ ще получат съобщение за него.', '1 човек от списъка няма да получи', 'защото отчетът няма списък с получатели', 'защото списъкът „Steering committee“ е архивиран', 'нито сега, нито по-късно'],
        },
    ],
] as const)('sending a filed report and starting a draft by itself, in %s', (locale, copy) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it("the definition's card says who gets it and why no draft starts, and offers nothing it would not do", async () => {
        const said = async (sending: boolean, change: Partial<StatusReportDefinitionData>) => {
            const page = await openList({ sending, definition: { ...DEFINITION, ...change } });
            const text = card().textContent!;
            expect(text).not.toMatch(PLACEHOLDERS);
            page.unmount();
            return text;
        };
        const all = await openList({ sending: true, definition: { ...DEFINITION, recipientList: STEERING, autoDraft: true } });
        expect(card().textContent).toContain(copy.to);
        expect(card().textContent).toContain(copy.itself);
        expect(await axe(all.container)).toHaveNoViolations();
        all.unmount();
        expect(await said(true, { recipientList: { ...STEERING, archived: true } })).toContain(copy.archived);
        const none = await said(true, {});
        expect([none.includes(copy.nobody), none.includes(copy.itself)]).toEqual([true, false]);
        for (const [i, autoDraftHeld] of (['NO_WRITER', 'WRITER_CANNOT', 'DRAFT_WAITS'] as const).entries()) {
            const text = await said(true, { autoDraft: true, autoDraftHeld });
            expect(text).toContain(copy.held[i]!);
            expect(text).not.toContain(copy.itself);
        }
        // Closed: one plain sentence where something was set up, and none where nothing was.
        const closed = await said(false, { recipientList: STEERING, autoDraft: true });
        expect([closed.includes(copy.off), closed.includes(copy.to), closed.includes(copy.itself)]).toEqual([true, false, false]);
        const bare = await said(false, {});
        expect([bare.includes(copy.off), bare.includes(copy.nobody)]).toEqual([false, false]);
    });

    it('a filed report says to how many people it was sent and when, or that it was not', async () => {
        const at = '2031-03-17T10:05:00.000Z';
        const sent = async (value: StatusReportData['sent']) => {
            const page = await openReport({ ...FILED, sent: value });
            const about = screen.getByTestId('pm-status-report-about').textContent!;
            const said = screen.queryByTestId('pm-status-report-sent')?.textContent ?? null;
            expect(about).not.toMatch(PLACEHOLDERS);
            if (value?.people === 3) expect(await axe(page.container)).toHaveNoViolations();
            page.unmount();
            return said;
        };
        const listName = STEERING.name;
        const three = await sent({ listName, state: 'SENT', at, people: 3 });
        expect(three).toContain(`${copy.sent[1]}, `);
        expect(three).toMatch(/2031/);
        expect(await sent({ listName, state: 'SENT', at, people: 1 })).toContain(copy.sent[2]);
        expect(await sent({ listName, state: 'SENT', at, people: 0 })).toContain(copy.sent[3]);
        expect(await sent({ listName, state: 'WAITING', at: null, people: null })).toBe(copy.sent[4]);
        expect(await sent({ listName, state: 'NOT_SENT', at: null, people: null })).toBe(copy.sent[5]);
        expect(await sent(null)).toBeNull();
    });

    it('its times and the days of the list are of the zone the report’s days are of, which is named', async () => {
        // Eleven in the evening of the 17th in UTC is one o'clock of the 18th in Sofia.
        const at = '2031-03-17T23:05:00.000Z';
        const late = { ...FILED, factsReadAt: at, createdAt: at, filedAt: at, sent: { listName: STEERING.name, state: 'SENT' as const, at, people: 3 } };
        const page = await openReport(late);
        const about = screen.getByTestId('pm-status-report-about').textContent!;
        // Read, filed and sent.
        expect(about.match(/01:05/g)).toHaveLength(3);
        expect(about).not.toMatch(/23:05/);
        expect(about).toContain(locale === 'en' ? 'All times are in the Europe/Sofia time zone.' : 'Всички часове са в часовата зона Europe/Sofia.');
        page.unmount();
        await openList({ table: { [`GET ${API}/projects/p1/status-reports`]: [200, { ...LIST, reports: [row(late)] }] } });
        expect(screen.getByTestId('pm-status-report-row').textContent).toMatch(/\b18\b/);
        expect(screen.getByTestId('pm-status-report-row').textContent).not.toMatch(/\b17\b/);
    });

    it('a browser that does not know the zone writes UTC and says so', async () => {
        const facts = { ...FILED.facts, period: { ...FILED.facts.period, timeZone: 'Mars/Olympus' } };
        await openReport({ ...FILED, facts });
        const about = screen.getByTestId('pm-status-report-about').textContent!;
        expect(about).toContain('09:00');
        expect(about).toMatch(/UTC/);
        expect(about).not.toMatch(/Mars/);
    });

    it('a draft the schedule started names nobody, on its page and in the list', async () => {
        const page = await openReport({ ...DRAFT, startedByItself: true, createdBy: null });
        const about = screen.getByTestId('pm-status-report-about').textContent!;
        expect(about).toContain(locale === 'en' ? 'By itself, ' : 'Автоматично, ');
        expect(about).not.toContain(locale === 'en' ? 'former member' : 'бивш');
        page.unmount();
        const reports = [row({ ...DRAFT, startedByItself: true, createdBy: null })];
        await openList({ table: { [`GET ${API}/projects/p1/status-reports`]: [200, { reports, timeZone: 'Europe/Sofia', nextCursor: null }] } });
        expect(screen.getByTestId('pm-status-report-row').textContent).toContain(copy.started);
    });

    it('before a report is filed the question says how many people it tells, as they are then', async () => {
        const PATH = `GET ${API}/status-reports/r2`;
        const asked = async (first: StatusReportWillSend | null, then = first) => {
            let now = first;
            const page = await openReport({ ...DRAFT, willSend: first }, { table: { [PATH]: () => [200, { ...DRAFT, willSend: now }] } });
            now = then;
            await click(copy.file);
            const dialog = await screen.findByRole('dialog');
            await waitFor(() => expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThan(1));
            await act(async () => {});
            const text = dialog.textContent!;
            expect(text).not.toMatch(PLACEHOLDERS);
            if (then?.leftOut) expect(await axe(dialog)).toHaveNoViolations();
            page.unmount();
            return text;
        };
        const will: StatusReportWillSend = { list: STEERING, people: 3, leftOut: 1, sending: true };
        // Two of them were put on the list since the page was opened.
        const text = await asked({ ...will, people: 1 }, will);
        expect(text).toContain(copy.asks[0]);
        expect(text).toContain(copy.asks[1]);
        expect(await asked({ ...will, leftOut: 0 })).not.toContain(copy.asks[1]);
        expect(await asked(null)).toContain(copy.asks[2]);
        expect(await asked({ ...will, people: 0, list: { ...STEERING, archived: true } })).toContain(copy.asks[3]);
        const off = await asked({ ...will, people: 0, sending: false });
        expect([off.includes(copy.asks[4]), off.includes(copy.asks[0])]).toEqual([true, false]);
    });
});

describe("the dialog's recipient list and schedule", () => {
    const DEFINITIONS = `${API}/projects/p1/status-report-definitions`;
    const lists = [
        { id: 'l1', name: 'Steering committee', projectId: null },
        { id: 'l2', name: 'Client', projectId: 'p1' },
    ];
    const edit = async (definition: StatusReportDefinitionData, sending = true) => {
        await openList({ sending, definition, table: { [`PUT ${DEFINITIONS}/d1`]: [200, definition], [LISTS]: [200, lists] } });
        await click('Edit Steering report');
        return screen.findByRole('dialog');
    };
    const body = () => writes().at(-1)!.body;
    const recipients = () => document.getElementById('pm-status-report-recipients')!;

    it.each(['en', 'bg'] as const)('offers both and saves them, with no accessibility violation (%s)', async (locale) => {
        mockLocale = locale;
        await openList({ sending: true, table: { [`PUT ${DEFINITIONS}/d1`]: [200, DEFINITION], [LISTS]: [200, lists] } });
        await click(locale === 'en' ? 'Edit Steering report' : 'Редактирай Steering report');
        const dialog = await screen.findByRole('dialog');
        const itself = within(dialog).getByRole('checkbox', { name: locale === 'en' ? /by itself/ : /да започва сама/ });
        expect(itself).toHaveAttribute('aria-checked', 'false');
        expect(itself).toHaveAccessibleDescription(locale === 'en' ? /Only a person files it/ : /приключва само от човек/);
        fireEvent.click(itself);
        await waitFor(() => expect(recipients().textContent).toContain(locale === 'en' ? 'Nobody' : 'Никого'));
        fireEvent.click(recipients());
        fireEvent.click(await screen.findByRole('option', { name: 'Steering committee' }));
        expect(recipients().textContent).toContain('Steering committee');
        expect(dialog.textContent).not.toMatch(PLACEHOLDERS);
        expect(await axe(dialog)).toHaveNoViolations();
        await click(locale === 'en' ? 'Save' : 'Запази', within(dialog));
        await waitFor(() => expect(body()).toMatchObject({ recipientListId: 'l1', autoDraft: true, ownerUserId: 'u-boris' }));
    });

    it('keeps an archived list it has, by its name, until it is changed', async () => {
        const dialog = await edit({ ...DEFINITION, recipientList: { id: 'gone', name: 'Old board', archived: true } });
        await waitFor(() => expect(recipients().textContent).toContain('Old board (archived)'));
        await click('Save', within(dialog));
        await waitFor(() => expect(body()).toMatchObject({ recipientListId: 'gone', autoDraft: false }));
    });

    it('asks who writes it before a draft starts by itself, but not about a writer who left', async () => {
        const nobody = { ...DEFINITION, owner: null };
        const dialog = await edit(nobody);
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /by itself/ }));
        await click('Save', within(dialog));
        expect(dialog.textContent).toContain('Choose who writes the report');
        expect(writes()).toEqual([]);
    });

    it('a definition whose writer left keeps its schedule, held, while something else is changed', async () => {
        const dialog = await edit({ ...DEFINITION, owner: null, autoDraft: true, autoDraftHeld: 'NO_WRITER' });
        await click('Save', within(dialog));
        await waitFor(() => expect(body()).toMatchObject({ ownerUserId: null, autoDraft: true }));
    });

    it('closed, neither is offered nor sent, and an answer of the release before reads the same', async () => {
        const dialog = await edit({ ...DEFINITION, recipientList: STEERING, autoDraft: true }, false);
        expect(within(dialog).queryByRole('checkbox', { name: /by itself/ })).toBeNull();
        expect(document.getElementById('pm-status-report-recipients')).toBeNull();
        await click('Save', within(dialog));
        await waitFor(() => expect(Object.keys(body() as object).sort()).toEqual(['frequency', 'name', 'ownerUserId', 'sections']));
        expect(calls.some((c) => c.url.includes('recipient-lists'))).toBe(false);
        const { recipientList: _list, autoDraft: _auto, autoDraftHeld: _held, ...older } = DEFINITION;
        const { willSend: _will, sent: _sent, startedByItself: _itself, ...olderReport } = FILED;
        document.body.innerHTML = '';
        await openList({ table: { [`GET ${DEFINITIONS}`]: [200, { definitions: [older], today: '2031-03-19' }] } });
        expect(card().textContent).not.toMatch(/sent|by itself/);
        document.body.innerHTML = '';
        await openReport(olderReport as StatusReportData);
        expect(screen.queryByTestId('pm-status-report-sent')).toBeNull();
    });
});
