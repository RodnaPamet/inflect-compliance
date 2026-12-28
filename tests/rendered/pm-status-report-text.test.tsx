/**
 * "Draft the text" on a status report's page (Islestone module 7.4d), rendered, in
 * English and in Bulgarian:
 *
 *   1. The button and what it says; the draft comes into the empty fields and waits
 *      under the ones a person wrote in, also what they wrote while it was awaited.
 *   2. It is saved by the person alone, each text with the answer it came from; before
 *      filing they are told which texts a model drafted.
 *   3. Their words come back, one by one or all at once, and nothing they changed is
 *      taken from them.
 *   4. Each refusal has its sentence; where the feature cannot be used there is no
 *      button, and only who can switch it on is told of the switch.
 *   5. A filed report says which of its texts a model drafted, and with which model.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

type Locale = 'en' | 'bg';
let mockLocale: Locale = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/projects/PLT/status/reports/r2',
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
import type { StatusReportData, StatusReportSectionKey, StatusReportTextDraft } from '@/lib/pm/status/report-types';
import { TooltipProvider } from '@inflect/ui/components/ui/tooltip';

import { statusFacts } from '../helpers/pm-status-facts';

const REPORT = '/api/t/acme/pm/status-reports/r2';
const ASK = `${REPORT}/draft-text`;
const SECTIONS = ['SUMMARY', 'DONE', 'BLOCKED', 'NEXT'] as const satisfies readonly StatusReportSectionKey[];
const READ = '2031-03-17T09:00:00.000Z';
const DRAFT: StatusReportData = {
    id: 'r2',
    projectId: 'p1',
    projectKey: 'PLT',
    projectArchived: false,
    definitionId: 'd1',
    name: 'Steering report',
    period: { from: '2031-03-10', to: '2031-03-16' },
    revision: 1,
    state: 'DRAFT',
    sections: SECTIONS.map((key) => ({ key, text: key === 'SUMMARY' ? 'What I wrote before.' : null })),
    facts: reportFactsOf(statusFacts(), SECTIONS),
    factsReadAt: READ,
    figuresOutOfDate: false,
    version: 3,
    createdBy: 'Ana',
    startedByItself: false,
    createdAt: READ,
    filedBy: null,
    filedAt: null,
    contentHash: null,
    corrects: null,
    correction: null,
    willSend: null,
    sent: null,
};
const ANSWER: StatusReportTextDraft = {
    answerId: 'module-answer:1',
    seal: 'as the server sealed it',
    model: 'a-model-1',
    figuresReadAt: READ,
    texts: [
        { key: 'SUMMARY', text: '2 items were finished.' },
        { key: 'DONE', text: 'PLT-1 Sign-in page was finished on 11 March.' },
        { key: 'BLOCKED', text: 'PLT-3 Billing waits for PLT-4 Contract.' },
    ],
};

type Answer = [number, unknown];
let calls: Array<{ method: string; url: string; body: unknown; ifMatch: string | null }> = [];
const writes = () => calls.filter((c) => c.method !== 'GET');
const refusal = (status: number, reason: string, more: Record<string, unknown> = {}): Answer => [status, { error: { code: 'CONFLICT', message: 'What the server says', details: { reason, ...more } } }];

async function open(table: Record<string, Answer | (() => Answer | Promise<Answer>)> = {}, { report = DRAFT, canWrite = true }: { report?: StatusReportData; canWrite?: boolean } = {}) {
    calls = [];
    const all: typeof table = { [`GET ${REPORT}`]: [200, report], [`GET ${ASK}`]: [200, { offer: { ask: true } }], [`POST ${ASK}`]: [200, ANSWER], [`DELETE ${ASK}?answer=module-answer%3A1`]: [204, undefined], ...table };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const found = all[`${method} ${url}`] ?? [404, { error: { code: 'NOT_FOUND', message: 'none' } }];
        const [status, body] = typeof found === 'function' ? await found() : found;
        const text = body === undefined ? '' : JSON.stringify(body);
        return { ok: status < 400, status, url, headers: new Headers({ 'content-type': 'application/json' }), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    const page = render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TooltipProvider>
                <StatusReportView reportId="r2" project={{ key: 'PLT', name: 'Platform' }} canWrite={canWrite} />
            </TooltipProvider>
        </SWRConfig>,
    );
    await screen.findByTestId('pm-status-report-about');
    return page;
}
const section = (key: StatusReportSectionKey) => within(screen.getByTestId(`pm-report-section-${key}`));
const field = (key: StatusReportSectionKey) => section(key).getByRole('textbox');
const type = (key: StatusReportSectionKey, value: string) => act(async () => void fireEvent.change(field(key), { target: { value } }));
const click = (name: string | RegExp, where: Pick<typeof screen, 'getByRole'> = screen) => act(async () => void fireEvent.click(where.getByRole('button', { name })));
const bar = () => within(screen.getByTestId('pm-report-text-draft'));
/** The page with the draft in it. */
async function drafted(...args: Parameters<typeof open>) {
    const page = await open(...args);
    await screen.findByTestId('pm-report-text-draft');
    await click('Draft the text');
    await waitFor(() => expect(bar().getByRole('status').textContent).toContain('Check it before you file the report.'));
    return page;
}
const PLACEHOLDERS = /statusReports|modelQuestion|projectStatus|\{\w+|undefined|NaN|Invalid/;

beforeEach(() => {
    mockLocale = 'en';
    for (const say of Object.values(mockToast)) say.mockReset();
});

describe.each([
    ['en', { ask: 'Draft the text', hint: 'Nothing is saved until you save it.', waiting: 'The AI is writing.', done: '1 section has a drafted text. Check it before you file the report. 2 sections already had your text.', mark: 'An AI model drafted this text.', use: 'Use the draft for “Summary”' }],
    ['bg', { ask: 'Напиши чернова на текста', hint: 'Нищо не се записва, докато не го запазите.', waiting: 'ИИ пише.', done: 'Има чернова на текста в 1 раздел. Проверете я, преди да приключите отчета. В 2 раздела вече имаше ваш текст.', mark: 'Черновата на този текст е написана от модел на ИИ.', use: 'Използвай черновата за „Обобщение“' }],
] as const)('in %s', (locale, copy) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('the draft fills what is empty, and waits under what a person wrote, while it was awaited too', async () => {
        let answer!: (a: Answer) => void;
        const { container } = await open({ [`POST ${ASK}`]: () => new Promise<Answer>((resolve) => (answer = resolve)) });
        await screen.findByTestId('pm-report-text-draft');
        expect(container.textContent).toContain(copy.hint);
        expect(await axe(container)).toHaveNoViolations();

        await click(copy.ask);
        expect(bar().getByRole('status').textContent).toContain(copy.waiting);
        expect(writes()).toEqual([{ method: 'POST', url: ASK, body: undefined, ifMatch: '"3"' }]);
        await type('BLOCKED', 'Written meanwhile.');
        await act(async () => answer([200, ANSWER]));

        expect(SECTIONS.map((key) => (field(key) as HTMLTextAreaElement).value)).toEqual(['What I wrote before.', 'PLT-1 Sign-in page was finished on 11 March.', 'Written meanwhile.', '']);
        expect(bar().getByRole('status').textContent).toContain(copy.done);
        expect(section('DONE').getByText(copy.mark)).toBeInTheDocument();
        expect(section('SUMMARY').getByText('2 items were finished.')).toBeInTheDocument();
        expect(section('SUMMARY').getByRole('button', { name: copy.use })).toBeInTheDocument();
        expect(section('BLOCKED').getByText('PLT-3 Billing waits for PLT-4 Contract.')).toBeInTheDocument();
        expect(writes()).toHaveLength(1);
        expect(container.textContent).not.toMatch(PLACEHOLDERS);
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('what a person keeps of it', () => {
    const saved = (sections: StatusReportData['sections']): StatusReportData => ({ ...DRAFT, version: 4, sections });

    it('is saved by them, each text with the server’s seal of its draft, and named before they file', async () => {
        const after = saved([{ key: 'SUMMARY', text: '2 items were finished.', drafted: { by: 'a-model-1', changed: false, olderFigures: false } }, { key: 'DONE', text: 'Changed.', drafted: { by: 'a-model-1', changed: true, olderFigures: false } }, { key: 'BLOCKED', text: 'Mine.' }, { key: 'NEXT', text: null }]);
        let now = DRAFT;
        await drafted({ [`GET ${REPORT}`]: () => [200, now], [`PUT ${REPORT}`]: () => [200, (now = after)] });
        await click(/Use the draft for “Summary”/);
        await type('DONE', 'Changed.');
        await type('BLOCKED', '');
        await type('BLOCKED', 'Mine.');
        await click('Save');
        const from = { seal: ANSWER.seal };
        expect(writes().at(-1)).toEqual({
            method: 'PUT',
            url: REPORT,
            ifMatch: '"3"',
            body: { sections: [{ key: 'SUMMARY', text: '2 items were finished.', drafted: from }, { key: 'DONE', text: 'Changed.', drafted: from }, { key: 'BLOCKED', text: 'Mine.' }] },
        });
        expect(screen.getByTestId('pm-status-report-ai-text')).toHaveTextContent('Summary, Done (model: a-model-1)');
        expect(section('DONE').getByText('An AI model drafted this text, and a person changed it.')).toBeInTheDocument();

        await click('File the report');
        expect(await screen.findByRole('dialog')).toHaveTextContent('An AI model drafted the text of: Summary, Done. Read it once more, because you file it as yours.');
    });

    it('puts their own words back, one section at a time, and keeps what they had changed in the draft', async () => {
        await drafted();
        await click(/Use the draft for “Summary”/);
        expect(field('SUMMARY')).toHaveValue('2 items were finished.');
        await type('SUMMARY', '2 items were finished, at last.');
        await click('Put my text back for “Summary”');
        expect(field('SUMMARY')).toHaveValue('What I wrote before.');
        expect(section('SUMMARY').getByText('2 items were finished, at last.')).toBeInTheDocument();
    });

    it('takes the whole draft back, and the log hears of it', async () => {
        await drafted();
        await click(/Use the draft for “Summary”/);
        await click('Take the draft back');
        expect(SECTIONS.map((key) => (field(key) as HTMLTextAreaElement).value)).toEqual(['What I wrote before.', '', '', '']);
        expect(bar().getByRole('status')).toHaveTextContent('The draft is gone, and your own text is as it was.');
        expect(writes().at(-1)).toMatchObject({ method: 'DELETE', url: `${ASK}?answer=module-answer%3A1` });
        expect(screen.queryByRole('button', { name: 'Take the draft back' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('but not what they changed in it: that is said, stays, and is no rejected draft', async () => {
        await drafted();
        await type('DONE', 'PLT-1 is finished, and I am glad of it.');
        await click('Take the draft back');
        expect(field('DONE')).toHaveValue('PLT-1 is finished, and I am glad of it.');
        expect(field('BLOCKED')).toHaveValue('');
        expect(bar().getByRole('status')).toHaveTextContent('What you changed in it stays: Done.');
        expect(writes().map((c) => c.method)).toEqual(['POST']);
    });

    it('is told when the figures were read again under a drafted text', async () => {
        await open({}, { report: saved([{ key: 'SUMMARY', text: 'S', drafted: { by: 'a-model-1', changed: false, olderFigures: true } }, ...DRAFT.sections.slice(1)]) });
        expect(section('SUMMARY').getByText(/The figures were read again after this\./)).toBeInTheDocument();
    });
});

describe('refused', () => {
    const says = async (answer: Answer) => {
        await open({ [`POST ${ASK}`]: answer });
        await screen.findByTestId('pm-report-text-draft');
        await click('Draft the text');
        await waitFor(() => expect(bar().queryByText(/The AI is writing/)).toBeNull());
        return bar();
    };

    it.each([
        ['AI_TURNED_OFF_FOR_WORKSPACE', /AI features are turned off for this workspace/],
        ['AI_ROLE_REQUIRED', /Your role here cannot ask the AI model/],
        ['AI_QUESTION_NOT_EVALUATED', /the AI model used here has not passed its evaluation/],
        ['AI_STOPPED', /AI is stopped here for now/],
        ['AI_MONTH_USED_UP', /The AI that the plan includes is used up for this month/],
        ['AI_DAILY_LIMIT_REACHED', /used up its AI answers for today/],
        ['AI_NO_FACTS', /not enough here/],
        ['AI_ANSWER_NOT_SUPPORTED', /something that the records do not say.*Try again, or go on by hand/],
        ['AI_NO_ANSWER', /no answer that can be used/],
    ])('%s has its sentence, and the fields are as they were', async (reason, sentence) => {
        const said = await says(refusal(409, reason));
        expect(said.getByText(sentence)).toBeInTheDocument();
        expect(field('SUMMARY')).toHaveValue('What I wrote before.');
        expect(field('DONE')).toHaveValue('');
        expect(screen.getByRole('button', { name: 'Draft the text' })).toBeEnabled();
    });

    it('names the items whose titles read as an order', async () => {
        expect((await says(refusal(403, 'AI_FACT_READS_AS_ORDER', { items: ['PLT-3', 'PLT-4'] }))).getByText(/reads like an instruction to the AI model: PLT-3, PLT-4\./)).toBeInTheDocument();
    });

    it.each([
        ['names the items whose titles seem to hold a key', ['PLT-3'], /hold a password or a key: PLT-3\./],
        ['says so without a name where there is none to give', [], /one of the texts seems to hold a password or a key\./],
    ])('%s', async (_what, items, sentence) => {
        expect((await says(refusal(403, 'AI_FACT_HOLDS_SECRET', { items }))).getByText(sentence)).toBeInTheDocument();
    });

    it('for another reason says what the server says, and reads the report again after somebody else’s change', async () => {
        const said = await says(refusal(409, 'VERSION_CONFLICT', { currentVersion: 4 }));
        expect(said.getByText('What the server says')).toBeInTheDocument();
        expect(calls.filter((c) => c.method === 'GET' && c.url === REPORT)).toHaveLength(2);
    });
});

describe('the button', () => {
    it('is not there where the draft cannot be had, nor for who may not write', async () => {
        const none = await open({ [`GET ${ASK}`]: [200, { offer: null }] });
        await waitFor(() => expect(calls.some((c) => c.url === ASK)).toBe(true));
        expect(screen.queryByRole('button', { name: 'Draft the text' })).toBeNull();
        none.unmount();
        await open({}, { canWrite: false });
        expect(calls.some((c) => c.url === ASK)).toBe(false);
        expect(screen.queryByTestId('pm-report-text-draft')).toBeNull();
    });

    it('is a word on the switch for who can turn it', async () => {
        const { container } = await open({ [`GET ${ASK}`]: [200, { offer: { ask: false, switchedOff: 'AI_TURNED_OFF_FOR_WORKSPACE' } }] });
        const line = await screen.findByTestId('pm-question-switched-off');
        expect(line).toHaveTextContent('AI features are turned off for this workspace');
        expect(within(line).getByRole('link')).toHaveAttribute('href', '/t/acme/admin/ai-features');
        expect(screen.queryByRole('button', { name: 'Draft the text' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('waits for figures of today', async () => {
        await open({}, { report: { ...DRAFT, figuresOutOfDate: true } });
        await screen.findByTestId('pm-report-text-draft');
        expect(screen.getByRole('button', { name: 'Draft the text' })).toBeDisabled();
        expect(bar().getByText('Update the figures first: the text is drafted from them.')).toBeInTheDocument();
    });
});

describe.each([
    ['en', 'Written with AI', 'Summary, Blocked (model: a-model-1)', ['An AI model drafted this text.', 'An AI model drafted this text, and a person changed it.']],
    ['bg', 'Написано с ИИ', 'Обобщение, Блокирани (модел: a-model-1)', ['Черновата на този текст е написана от модел на ИИ.', 'Черновата на този текст е написана от модел на ИИ и е променена от човек.']],
] as const)('a filed report in %s', (locale, label, which, [written, changed]) => {
    it('says which of its texts a model drafted, over the sections and under each', async () => {
        mockLocale = locale;
        const filed: StatusReportData = {
            ...DRAFT,
            state: 'FILED',
            filedBy: 'Boris',
            filedAt: '2031-03-17T10:00:00.000Z',
            contentHash: 'c'.repeat(64),
            sections: [{ key: 'SUMMARY', text: 'S', drafted: { by: 'a-model-1', changed: false, olderFigures: false } }, { key: 'DONE', text: 'Mine.' }, { key: 'BLOCKED', text: 'B', drafted: { by: 'a-model-1', changed: true, olderFigures: false } }],
        };
        const { container } = await open({}, { report: filed });
        expect(screen.getByText(label)).toBeInTheDocument();
        expect(screen.getByTestId('pm-status-report-ai-text')).toHaveTextContent(which);
        expect(section('SUMMARY').getByText(written)).toBeInTheDocument();
        expect(section('BLOCKED').getByText(changed)).toBeInTheDocument();
        expect(section('DONE').queryByText(written)).toBeNull();
        expect(calls.some((c) => c.url === ASK)).toBe(false);
        expect(await axe(container)).toHaveNoViolations();
    });
});
