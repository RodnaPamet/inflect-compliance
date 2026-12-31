/**
 * "Suggest with AI" on an intake request (Islestone module 7.2b), rendered, in
 * English and in Bulgarian:
 *
 *   1. A click asks once; the "Accept" dialog opens filled in, with why beside
 *      each field, and an accept sends what the person left there.
 *   2. Changed, closed, left: the reason goes with the choice it was for, and the
 *      server is told when nobody accepted from it.
 *   3. The page stays usable while it is asked, and nothing a person has open is
 *      covered by the answer.
 *   4. Each refusal in the reader's words, the expected one too.
 *   5. Where it is not offered there is nothing, but for whoever can switch it on.
 */
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

type Locale = 'en' | 'bg';
let mockLocale: Locale = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
let mockSearch = '';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/intake',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockRead = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (url: string) => mockRead(url.replace(/^\/api\/t\/acme/, '')) }));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

import { IntakeView } from '@/components/pm/intake/IntakeView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { ApiClientError } from '@/lib/api-client';
import type { IntakeAffordances, IntakeRequestDetail, IntakeSuggestion } from '@/lib/pm/intake/types';
import type { QuestionOffer } from '@/lib/pm/question-offer';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [
        { id: 'p-1', teamId: 't-core', name: 'Islands', keyPrefix: 'ISL', archived: false },
        { id: 'p-2', teamId: 't-sea', name: 'Harbour', keyPrefix: 'HAR', archived: false },
    ],
    teams: [{ id: 't-core', name: 'Core' }, { id: 't-sea', name: 'Sea' }],
    states: [
        { id: 's-core', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true },
        { id: 's-sea', teamId: 't-sea', name: 'Waiting', category: 'UNSTARTED', isDefault: true },
    ],
    types: [{ id: 'ty-task', name: 'Task', icon: null, color: null }, { id: 'ty-bug', name: 'Bug', icon: null, color: null }],
    labels: [
        { id: 'l-boats', teamId: 't-sea', name: 'boats', color: null },
        { id: 'l-any', teamId: null, name: 'visitors', color: null },
    ],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
};
const ITEMS: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: true };
const TRIAGE: IntakeAffordances = { view: true, triage: true, createItems: true, manage: false };

const REQUEST: IntakeRequestDetail = {
    id: 'r-1',
    projectId: 'p-1',
    channel: 'EMAIL',
    formId: null,
    formName: null,
    status: 'PENDING',
    title: 'The ferry page crashes',
    requesterUserId: null,
    snoozedUntil: null,
    decidedAt: null,
    declineReason: null,
    workItemId: null,
    mergedIntoWorkItemId: null,
    mergedIntoRequestId: null,
    version: 3,
    createdAt: '2026-12-18T09:00:00.000Z',
    body: 'It crashes for every visitor.',
    answers: [],
    snoozedByUserId: null,
    decidedByUserId: null,
    declineExplanation: null,
    internalRemark: null,
    workItemKey: null,
    mergedIntoWorkItemKey: null,
    mergedRequestCount: 0,
    requesterName: null,
    requesterEmail: null,
    requesterUpdates: 'NONE',
    senderCheck: null,
    attachmentsDropped: 0,
    followUps: [],
    senderBlockable: false,
};
const NEXT: IntakeRequestDetail = { ...REQUEST, id: 'r-2', title: 'New chairs' };

const SUGGESTION: IntakeSuggestion = {
    answerId: 'module-answer:1',
    model: 'claude-made-up',
    project: { id: 'p-2', why: 'It is about the ferry.' },
    type: { id: 'ty-bug', why: '<b>It crashes.</b>' },
    labels: [{ id: 'l-boats', why: 'A ferry is a boat.' }, { id: 'l-any', why: 'Every visitor sees it.' }],
    priority: { value: 'HIGH', why: 'It crashes for every visitor.' },
    gone: [],
};
const SHOWN = { projectId: 'p-2', typeId: 'ty-bug', labelIds: ['l-boats', 'l-any'], priority: 'HIGH' };

const ASK = '/api/t/acme/pm/intake/requests/r-1/suggestion';
const ACCEPT = '/api/t/acme/pm/intake/requests/r-1/accept';
const DISMISS = `${ASK}/dismiss`;
const sentTo = (url: string) => mockSend.mock.calls.filter(([, to]) => to === url);

/** What the server answers when it is asked, when the test says so. */
let answer: { give: (s: IntakeSuggestion) => Promise<void>; refuse: (e: unknown) => Promise<void> };

const ui = (affordances: IntakeAffordances, suggestion: QuestionOffer | undefined, config: WorkItemViewConfig) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <WorkConfigProvider config={config} affordances={ITEMS}>
            <main>
                <IntakeView title="Intake" affordances={affordances} suggestion={suggestion} />
            </main>
        </WorkConfigProvider>
    </SWRConfig>
);
function page({ request = REQUEST, affordances = TRIAGE, offer = { ask: true }, config = CONFIG }: { request?: IntakeRequestDetail; affordances?: IntakeAffordances; offer?: QuestionOffer; config?: WorkItemViewConfig } = {}) {
    mockRead.mockImplementation(async (path: string) => {
        if (path.endsWith('/similar')) return { hits: [] };
        if (path === '/pm/intake/requests/r-1') return request;
        if (path === '/pm/intake/requests/r-2') return NEXT;
        if (path.startsWith('/pm/intake/requests?')) return { items: [request, NEXT], pageInfo: { hasNextPage: false } };
        if (path === '/pm/members') return [];
        throw new Error(`unexpected read ${path}`);
    });
    const view = render(ui(affordances, offer, config));
    return { ...view, again: () => view.rerender(ui(affordances, offer, config)) };
}

const WORDS = {
    en: { ask: 'Suggest with AI', accept: 'Accept', dialog: 'Accept the request', project: 'Project', type: 'Type', labels: 'Labels', priority: 'Priority', high: 'High', why: 'Why: ', cancel: 'Cancel', asking: /reading the request/, note: /An AI model \(claude-made-up\) filled this in/ },
    bg: { ask: 'Предложение от ИИ', accept: 'Приемане', dialog: 'Приемане на заявката', project: 'Проект', type: 'Вид', labels: 'Етикети', priority: 'Приоритет', high: 'Висок', why: 'Защо: ', cancel: 'Отказ', asking: /чете заявката\. Това/, note: /Модел на ИИ \(claude-made-up\) попълни това/ },
} as const;
const noKeyShown = (el: HTMLElement) => expect(el.textContent).not.toMatch(/modules\.pm|\{\w+[,}]/);

const askButton = (locale: Locale = 'en') => screen.findByRole('button', { name: WORDS[locale].ask });
const dialogShown = (locale: Locale = 'en') => screen.findByRole('dialog', { name: WORDS[locale].dialog });
const field = (dialog: HTMLElement, name: string) => within(dialog).getByRole('combobox', { name });
/** Ask, and let the server answer. */
async function filled(suggestion = SUGGESTION, locale: Locale = 'en') {
    await userEvent.click(await askButton(locale));
    await answer.give(suggestion);
    return dialogShown(locale);
}

beforeEach(() => {
    mockLocale = 'en';
    mockSearch = '';
    mockRead.mockReset();
    mockSend.mockReset();
    mockSend.mockImplementation((_method: string, url: string) => {
        if (url === ASK) {
            return new Promise((resolve, reject) => {
                answer = {
                    give: (s) => act(async () => resolve(s)),
                    refuse: (e) => act(async () => reject(e)),
                };
            });
        }
        if (url === ACCEPT) return Promise.resolve({ ...REQUEST, status: 'ACCEPTED', version: 4 });
        if (url === DISMISS) return Promise.resolve({ ok: true });
        throw new Error(`unexpected write ${url}`);
    });
});

describe('1. asked for, filled in, accepted', () => {
    it.each(['en', 'bg'] as const)('the dialog opens with what was suggested and why, and without an accessibility violation (%s)', async (locale) => {
        mockLocale = locale;
        const w = WORDS[locale];
        const { container } = page();
        const button = await askButton(locale);
        expect(button).toHaveAccessibleDescription(/AI model reads|ИИ чете/);
        await userEvent.click(button);
        expect(screen.getAllByRole('status').some((s) => w.asking.test(s.textContent ?? ''))).toBe(true);
        // A second press while it is asked asks nothing: it would be paid for.
        await userEvent.click(button);
        expect(sentTo(ASK)).toHaveLength(1);
        expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(await axe(container)).toHaveNoViolations();

        await answer.give(SUGGESTION);
        const dialog = await dialogShown(locale);
        expect(dialog).toHaveTextContent(w.note);
        expect(field(dialog, w.project)).toHaveTextContent('Harbour');
        expect(field(dialog, w.project)).toHaveAccessibleDescription(`${w.why}It is about the ferry.`);
        expect(field(dialog, w.type)).toHaveTextContent('Bug');
        // What a model wrote is text.
        expect(field(dialog, w.type)).toHaveAccessibleDescription(`${w.why}<b>It crashes.</b>`);
        expect(dialog.querySelector('b')).toBeNull();
        expect(field(dialog, w.labels)).toHaveAccessibleDescription(/boats: A ferry is a boat\.\s*visitors: Every visitor sees it\./);
        expect(field(dialog, w.priority)).toHaveTextContent(w.high);
        expect(field(dialog, w.priority)).toHaveAccessibleDescription(`${w.why}It crashes for every visitor.`);
        noKeyShown(dialog);
        expect(await axe(dialog)).toHaveNoViolations();
        expect(sentTo(ACCEPT)).toHaveLength(0);
    });

    it('an accept sends the fields as they are, and what had been suggested beside them', async () => {
        page();
        const dialog = await filled();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(sentTo(ACCEPT)).toEqual([['POST', ACCEPT, { ...SHOWN, stateId: 's-sea', suggestion: { answerId: 'module-answer:1', ...SHOWN } }, { ifMatch: 3 }]]);
        // Accepted, so nobody says that it was not.
        expect(sentTo(DISMISS)).toHaveLength(0);
    });

    it('"Accept" itself is as it was: empty, and says nothing of a suggestion', async () => {
        page();
        await userEvent.click(await screen.findByRole('button', { name: 'Accept' }));
        const dialog = await dialogShown();
        expect(within(dialog).queryByText(/AI model/)).toBeNull();
        expect(within(dialog).queryByRole('combobox', { name: 'Labels' })).toBeNull();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
        await waitFor(() => expect(sentTo(ACCEPT)).toHaveLength(1));
        expect(sentTo(ACCEPT)[0]![2]).toEqual({ typeId: 'ty-task', priority: 'NONE', stateId: 's-core' });
        expect(sentTo(ASK)).toHaveLength(0);
    });
});

describe('2. changed, closed, left', () => {
    const pick = async (dialog: HTMLElement, name: string, option: string) => {
        await userEvent.click(field(dialog, name));
        await userEvent.click(await screen.findByRole('option', { name: new RegExp(`^${option}`) }));
    };

    it('a reason stands only beside the choice it was for, and the person’s choice is what is sent', async () => {
        page();
        const dialog = await filled();
        await pick(dialog, 'Priority', 'Low');
        expect(field(dialog, 'Priority')).not.toHaveAccessibleDescription();
        // Another project takes that team's labels with it.
        await pick(dialog, 'Project', 'Islands');
        expect(field(dialog, 'Project')).not.toHaveAccessibleDescription();
        expect(field(dialog, 'Labels')).not.toHaveAccessibleDescription();
        expect(field(dialog, 'Type')).toHaveAccessibleDescription('Why: <b>It crashes.</b>');
        await userEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
        await waitFor(() => expect(sentTo(ACCEPT)).toHaveLength(1));
        expect(sentTo(ACCEPT)[0]![2]).toEqual({ typeId: 'ty-bug', priority: 'LOW', stateId: 's-core', labelIds: [], suggestion: { answerId: 'module-answer:1', ...SHOWN } });
    });

    it('closing the dialog tells the server once, and the next "Accept" is empty', async () => {
        page();
        const dialog = await filled();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(sentTo(DISMISS)).toEqual([['POST', DISMISS, { answerId: 'module-answer:1', shown: true }]]);
        await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
        const empty = await dialogShown();
        expect(field(empty, 'Type')).toHaveTextContent('Task');
        await userEvent.click(within(empty).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(sentTo(DISMISS)).toHaveLength(1);
    });

    it('an accept that was refused keeps the dialog, its reasons and the suggestion', async () => {
        page();
        const dialog = await filled();
        mockSend.mockRejectedValueOnce(new ApiClientError('The request changed since you read it.', 'CONFLICT', 409, { reason: 'VERSION_CONFLICT' }, undefined, 'The request changed since you read it.'));
        await userEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('The request changed since you read it.');
        expect(field(dialog, 'Type')).toHaveAccessibleDescription('Why: <b>It crashes.</b>');
        expect(sentTo(DISMISS)).toHaveLength(0);
    });

    it('says which fields hold less than was suggested, also from a page opened earlier', async () => {
        page({ config: { ...CONFIG, types: [CONFIG.types[0]!] } });
        const dialog = await filled({ ...SUGGESTION, labels: [SUGGESTION.labels[1]!], gone: ['labels'] });
        expect(dialog).toHaveTextContent('It also suggested something that cannot be chosen now: Labels, Type.');
        expect(field(dialog, 'Type')).toHaveTextContent('Task');
        expect(field(dialog, 'Type')).not.toHaveAccessibleDescription();
    });
});

describe('3. while it is asked', () => {
    it('another dialog is not covered: the suggestion waits for a click', async () => {
        page();
        await userEvent.click(await askButton());
        await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
        const decline = await screen.findByRole('dialog', { name: 'Decline the request' });
        await answer.give(SUGGESTION);
        expect(screen.queryByRole('dialog', { name: 'Accept the request' })).toBeNull();
        await userEvent.click(within(decline).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.getAllByRole('status').some((s) => s.textContent === 'The suggestion is ready.')).toBe(true);
        expect(sentTo(DISMISS)).toHaveLength(0);
        await userEvent.click(screen.getByRole('button', { name: 'Open the suggestion' }));
        expect(field(await dialogShown(), 'Type')).toHaveTextContent('Bug');
        expect(sentTo(ASK)).toHaveLength(1);
    });

    it.each([
        ['before the answer', false],
        ['with the answer there', true],
    ])('a request that is left takes its suggestion with it, %s', async (_when, first) => {
        const { again } = page();
        await userEvent.click(await askButton());
        const leave = async () => {
            mockSearch = 'request=r-2';
            again();
            await screen.findByRole('heading', { name: 'New chairs' });
        };
        if (first) {
            await userEvent.click(screen.getByRole('button', { name: 'Snooze' }));
            await answer.give(SUGGESTION);
            await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
            await leave();
        } else {
            await leave();
            await answer.give(SUGGESTION);
        }
        await waitFor(() => expect(sentTo(DISMISS)).toEqual([['POST', DISMISS, { answerId: 'module-answer:1', shown: false }]]));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByText('The suggestion is ready.')).toBeNull();
        // The other request can be asked about.
        expect(await askButton()).toHaveAttribute('aria-disabled', 'false');
    });
});

describe('4. no suggestion', () => {
    const refused = (reason: string | undefined, details: object = {}, message = 'A sentence of the server.') => new ApiClientError(message, 'X', 409, { reason, ...details }, undefined, message);

    it.each<[string, unknown, Record<Locale, RegExp>]>([
        ['a request that reads like an order, which is expected', refused('AI_FACT_READS_AS_ORDER', { facts: ['text:2'] }), { en: /^The request reads like an instruction .* by hand\.$/, bg: /^Заявката звучи като нареждане .* сами\.$/ }],
        ['a label and a project that read like one, by their names', refused('AI_FACT_READS_AS_ORDER', { facts: ['label:l-any', 'project:p-2'] }), { en: /: visitors, Harbour\.$/, bg: /: visitors, Harbour\.$/ }],
        ['a label this page has not heard of', refused('AI_FACT_READS_AS_ORDER', { facts: ['label:new'] }), { en: /one of the texts reads like/, bg: /един от текстовете звучи/ }],
        ['a request with a key in it', refused('AI_FACT_HOLDS_SECRET', { facts: ['text:2'] }), { en: /^The request seems to hold a password or a key.* by hand\.$/, bg: /^Заявката изглежда съдържа парола или ключ.* сами\.$/ }],
        ['a label with one, by the start of its name, which is the secret', refused('AI_FACT_HOLDS_SECRET', { facts: ['label:l-any'] }), { en: /hold a password or a key: vis…\.$/, bg: /парола или ключ: vis…\.$/ }],
        ['the month’s amount, and when it is whole again', refused('AI_MONTH_USED_UP'), { en: /used up for this month\. You can ask again from the first day of next month \(UTC\)\.$/, bg: /за този месец е изчерпан\. Отново може да питате от първо число на следващия месец \(UTC\)\.$/ }],
        ['the day’s number', refused('AI_DAILY_LIMIT_REACHED'), { en: /used up/, bg: /изчерпало/ }],
        ['a stop', refused('AI_STOPPED'), { en: /stopped here/, bg: /спрян тук/ }],
        ['an answer the facts do not hold', refused('AI_ANSWER_NOT_SUPPORTED', { faults: ['MODULE_CHECK'] }), { en: /do not say/, bg: /не се вижда/ }],
        ['a request that somebody decided meanwhile, in the server’s words', refused('ALREADY_DECIDED', {}, 'This request was already accepted.'), { en: /^This request was already accepted\.$/, bg: /^This request was already accepted\.$/ }],
        ['a lost connection', new TypeError('Failed to fetch'), { en: /could not be asked/, bg: /не можа да бъде попитан/ }],
    ])('%s', async (_what, error, says) => {
        for (const locale of ['en', 'bg'] as const) {
            mockLocale = locale;
            const { unmount, container } = page();
            await userEvent.click(await askButton(locale));
            await answer.refuse(error);
            expect(await screen.findByRole('alert')).toHaveTextContent(says[locale]);
            expect(screen.queryByRole('dialog')).toBeNull();
            noKeyShown(container);
            // And it can be asked again.
            expect(await askButton(locale)).toHaveAttribute('aria-disabled', 'false');
            unmount();
        }
    });

    it('nothing in the request to go by: a sentence, no empty dialog, and nothing left to decide', async () => {
        page();
        await userEvent.click(await askButton());
        await answer.give({ ...SUGGESTION, project: null, type: null, labels: [], priority: null });
        expect(screen.getAllByRole('status').some((s) => /found nothing in the request/.test(s.textContent ?? ''))).toBe(true);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(sentTo(DISMISS)).toHaveLength(0);
    });
});

describe('5. where it is offered', () => {
    it.each<[string, Parameters<typeof page>[0]]>([
        ['it cannot be used here', { offer: null }],
        ['the person may not create work items', { affordances: { ...TRIAGE, createItems: false } }],
        ['the person may only read', { affordances: { view: true, triage: false, createItems: false, manage: false } }],
        ['the request is decided', { request: { ...REQUEST, status: 'DECLINED', declineReason: 'OTHER', decidedAt: '2026-12-19T09:00:00.000Z' } }],
    ])('nothing is there where %s', async (_why, given) => {
        const { container } = page(given);
        await screen.findByRole('heading', { name: REQUEST.title });
        expect(screen.queryByRole('button', { name: 'Suggest with AI' })).toBeNull();
        expect(container).not.toHaveTextContent(/AI model|AI features/);
    });

    it.each([
        ['AI_TURNED_OFF_FOR_WORKSPACE', /turned off for this workspace/],
        ['LOCAL_ONLY_RESIDENCY', /sends nothing to an external AI provider/],
    ] as const)('whoever can switch it on is told where, and sees no button: %s', async (switchedOff, says) => {
        const { container } = page({ offer: { ask: false, switchedOff } });
        expect(await screen.findByText(says)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open AI features' })).toHaveAttribute('href', '/t/acme/admin/ai-features');
        expect(screen.queryByRole('button', { name: 'Suggest with AI' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });
});
