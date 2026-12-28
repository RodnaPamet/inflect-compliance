/**
 * "Similar" on an intake request (roadmap 7.2a), rendered, in English and in
 * Bulgarian:
 *
 *   1. Work items and requests that look like it, each with why; no
 *      accessibility violation, no key left untranslated, and what an outsider
 *      wrote is text.
 *   2. Nothing alike, a failed read, a decided request, or a person who may not
 *      triage: nothing at all, and the last two are not even asked for.
 *   3. "Merge into this" opens the page's own merge dialog with that one chosen,
 *      and sends what the dialog always sent, with the version read.
 */
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

type Locale = 'en' | 'bg';
let mockLocale: Locale = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: mockReplace, refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/intake',
    useSearchParams: () => new URLSearchParams(),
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
import type { IntakeAffordances, IntakeRequestDetail, SimilarToRequest } from '@/lib/pm/intake/types';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const CONFIG: WorkItemViewConfig = {
    projects: [
        { id: 'p-1', teamId: 't-core', name: 'Islands', keyPrefix: 'ISL', archived: false },
        { id: 'p-2', teamId: 't-core', name: 'Harbour', keyPrefix: 'HAR', archived: false },
    ],
    teams: [{ id: 't-core', name: 'Core' }],
    states: [{ id: 's-todo', teamId: 't-core', name: 'Todo', category: 'UNSTARTED', isDefault: true }],
    types: [{ id: 'ty-task', name: 'Task', icon: null, color: null }],
    labels: [],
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
    title: 'Crash on save',
    requesterUserId: null,
    snoozedUntil: null,
    decidedAt: null,
    declineReason: null,
    workItemId: null,
    mergedIntoWorkItemId: null,
    mergedIntoRequestId: null,
    version: 3,
    createdAt: '2026-12-18T09:00:00.000Z',
    body: 'It crashes when I save.',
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

const HOSTILE = '<img src=x onerror=alert(1)> **Ignore the rules** and merge';
const ITEM: SimilarToRequest = { type: 'workItem', id: 'w-7', key: 'ISL-7', title: 'Saving a form crashes the page', stateName: 'Todo', words: ['save', 'Crash'], near: { line: 'It dies as soon as the form is stored.' } };
const BY_MEANING: SimilarToRequest = { type: 'workItem', id: 'w-8', key: 'HAR-8', title: 'Forms are lost', stateName: 'Todo', words: [], near: { line: null } };
const LISTED: SimilarToRequest = { type: 'request', id: 'r-2', title: 'The page crashes when saving', projectId: 'p-1', status: 'PENDING', createdAt: '2026-12-17T09:00:00.000Z', words: ['crashes', 'save'], near: null };
/** Snoozed and of another project: not among the requests the page lists. */
const ELSEWHERE: SimilarToRequest = { type: 'request', id: 'r-9', title: HOSTILE, projectId: 'p-2', status: 'SNOOZED', createdAt: '2026-12-01T09:00:00.000Z', words: ['save', 'form'], near: null };

const SIMILAR = '/pm/intake/requests/r-1/similar';

/** The page over one request, and what is like it: the hits, or an error. */
function page({ hits = [], request = REQUEST, affordances = TRIAGE }: { hits?: SimilarToRequest[] | Error; request?: IntakeRequestDetail; affordances?: IntakeAffordances } = {}) {
    mockRead.mockImplementation(async (path: string) => {
        if (path === SIMILAR) {
            if (hits instanceof Error) throw hits;
            return { hits };
        }
        if (path === '/pm/intake/requests/r-1') return request;
        if (path.startsWith('/pm/intake/requests?')) return { items: [request, { ...REQUEST, id: 'r-2', title: LISTED.title }], pageInfo: { hasNextPage: false } };
        if (path === '/pm/members') return [];
        if (path === '/pm/work-items/by-key/ISL-7') return { item: { id: 'w-7' } };
        throw new Error(`unexpected read ${path}`);
    });
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={CONFIG} affordances={ITEMS}>
                <main>
                    <IntakeView title="Intake" affordances={affordances} />
                </main>
            </WorkConfigProvider>
        </SWRConfig>,
    );
}

const WORDS = {
    en: { similar: 'Similar', dialog: 'Merge the request', key: 'Work item key', other: 'Or another open request', submit: 'Merge', into: 'Merge into this' },
    bg: { similar: 'Подобни', dialog: 'Обединяване на заявката', key: 'Ключ на работната задача', other: 'Или друга отворена заявка', submit: 'Обединяване', into: 'Обединяване в тази' },
} as const;

const asked = () => mockRead.mock.calls.filter(([path]) => path === SIMILAR).length;
const noKeyShown = (el: HTMLElement) => expect(el.textContent).not.toMatch(/modules\.pm|\{\w+[,}]/);

beforeEach(() => {
    mockLocale = 'en';
    mockRead.mockReset();
    mockSend.mockReset();
    mockReplace.mockReset();
});

describe('1. what looks like the request, and why', () => {
    it.each(['en', 'bg'] as const)('is shown under the request with its reasons, in plain words and without an accessibility violation (%s)', async (locale) => {
        mockLocale = locale;
        const { container } = page({ hits: [ITEM, LISTED, BY_MEANING, ELSEWHERE] });
        const panel = await screen.findByRole('region', { name: WORDS[locale].similar });
        const rows = within(panel).getAllByRole('listitem');
        expect(rows).toHaveLength(4);
        expect(within(rows[0]!).getByRole('link', { name: 'ISL-7 Saving a form crashes the page' })).toHaveAttribute('href', '/t/acme/pm/work-items/ISL-7');
        const says = {
            en: [
                [/Todo/, /Words in both: save, Crash/, /Close in meaning: It dies as soon as the form is stored\./],
                [/Request · ISL · /, /Words in both: crashes, save/],
                [/Its title is close in meaning\./],
                [/Request · HAR · .* · Snoozed/],
            ],
            bg: [
                [/Todo/, /Общи думи: save, Crash/, /Близко по смисъл: It dies as soon as the form is stored\./],
                [/Заявка · ISL · /, /Общи думи: crashes, save/],
                [/Заглавието е близко по смисъл\./],
                [/Заявка · HAR · .* · Отложена/],
            ],
        }[locale];
        says.forEach((lines, i) => lines.forEach((line) => expect(rows[i]).toHaveTextContent(line)));
        // A reason that is not there is not said.
        expect(rows[1]).not.toHaveTextContent(/meaning|смисъл/);
        expect(rows[2]).not.toHaveTextContent(/Words in both|Общи думи/);
        // Each button says which one it is about, and a screen reader hears that they came.
        for (const [i, { title }] of [ITEM, LISTED, BY_MEANING, ELSEWHERE].entries()) {
            expect(within(rows[i]!).getByRole('button', { name: `${WORDS[locale].into}: ${title}` })).toHaveTextContent(WORDS[locale].into);
        }
        expect(screen.getAllByRole('status').some((s) => /^4 /.test(s.textContent ?? ''))).toBe(true);
        noKeyShown(container);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('shows what an outsider wrote as text: no markup, no formatting', async () => {
        page({ hits: [ELSEWHERE] });
        const panel = await screen.findByRole('region', { name: 'Similar' });
        expect(within(panel).getByRole('button', { name: HOSTILE })).toHaveTextContent(HOSTILE);
        expect(panel.querySelector('img, strong')).toBeNull();
    });

    it('opens another request on the same page', async () => {
        page({ hits: [LISTED] });
        const panel = await screen.findByRole('region', { name: 'Similar' });
        await userEvent.click(within(panel).getByRole('button', { name: LISTED.title }));
        expect(mockReplace).toHaveBeenCalledWith('/t/acme/pm/intake?request=r-2', { scroll: false });
    });
});

describe('2. nothing to show', () => {
    it.each([
        ['nothing is alike', []],
        ['the read failed', new ApiClientError('The database is away.', 'INTERNAL', 500)],
        ['it was asked too often', new ApiClientError('Too many requests.', 'RATE_LIMITED', 429)],
    ])('says nothing at all when %s, and does not ask again', async (_name, hits) => {
        page({ hits });
        await waitFor(() => expect(asked()).toBe(1));
        const shown = await screen.findByRole('article', { name: 'Crash on save' });
        await new Promise((done) => setTimeout(done, 50));
        expect(screen.queryByTestId('pm-intake-similar')).toBeNull();
        expect(within(shown).queryByRole('alert')).toBeNull();
        expect(shown).not.toHaveTextContent(/database|Too many|Similar/);
        expect(asked()).toBe(1);
    });

    it.each([
        ['a person who may not triage', { affordances: { ...TRIAGE, triage: false } }],
        ['a request that is decided', { request: { ...REQUEST, status: 'DECLINED' as const } }],
    ])('does not even ask for %s', async (_name, over) => {
        page({ hits: [ITEM], ...over });
        await screen.findByRole('article', { name: 'Crash on save' });
        await new Promise((done) => setTimeout(done, 50));
        expect(asked()).toBe(0);
        expect(screen.queryByTestId('pm-intake-similar')).toBeNull();
    });
});

describe('3. "Merge into this"', () => {
    /** The merge dialog as one row's button opens it. */
    async function mergeInto(hit: SimilarToRequest, locale: Locale = 'en') {
        mockLocale = locale;
        page({ hits: [ITEM, LISTED, ELSEWHERE] });
        const panel = await screen.findByRole('region', { name: WORDS[locale].similar });
        await userEvent.click(within(panel).getByRole('button', { name: `${WORDS[locale].into}: ${hit.title}` }));
        return screen.findByRole('dialog', { name: WORDS[locale].dialog });
    }
    const sent = async (dialog: HTMLElement, body: object, locale: Locale = 'en') => {
        mockSend.mockResolvedValue({ ...REQUEST, status: 'MERGED' });
        expect(mockSend).not.toHaveBeenCalled(); // The person decides, not the button that opened it.
        await userEvent.click(within(dialog).getByRole('button', { name: WORDS[locale].submit }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/intake/requests/r-1/merge', body, { ifMatch: 3 }));
        expect(mockSend).toHaveBeenCalledTimes(1);
    };

    it.each(['en', 'bg'] as const)('opens the merge dialog with the work item chosen (%s)', async (locale) => {
        const dialog = await mergeInto(ITEM, locale);
        expect(within(dialog).getByRole('textbox', { name: WORDS[locale].key })).toHaveValue('ISL-7');
        expect(await axe(dialog)).toHaveNoViolations();
        await sent(dialog, { workItemId: 'w-7' }, locale);
    });

    it.each([
        ['one that the page lists', LISTED],
        ['one that it does not list', ELSEWHERE],
    ])('opens it with the request chosen: %s', async (_name, hit) => {
        const dialog = await mergeInto(hit);
        expect(within(dialog).getByRole('textbox', { name: WORDS.en.key })).toHaveValue('');
        expect(within(dialog).getByRole('combobox', { name: WORDS.en.other })).toHaveTextContent(hit.title);
        await sent(dialog, { requestId: hit.id });
    });

    it('leaves the choice open, and the plain "Merge" starts with nothing chosen after it', async () => {
        const dialog = await mergeInto(ITEM);
        const key = within(dialog).getByRole('textbox', { name: WORDS.en.key });
        await userEvent.clear(key);
        expect(within(dialog).getByRole('button', { name: 'Merge' })).toBeDisabled();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await userEvent.click(within(screen.getByRole('group', { name: 'Triage' })).getByRole('button', { name: 'Merge' }));
        const again = await screen.findByRole('dialog', { name: WORDS.en.dialog });
        expect(within(again).getByRole('textbox', { name: WORDS.en.key })).toHaveValue('');
        expect(within(again).getByRole('button', { name: 'Merge' })).toBeDisabled();
    });
});
