/**
 * THE AUDIT PILOT SET-UP PAGE, rendered (#3807, the page for step 3c's set-up,
 * which was a script the production image could not run).
 *
 *   1. IT OPENS ON A DRY RUN: the first request is `{ apply: false }`, and the
 *      steps it reports are shown as what WOULD happen.
 *   2. ONLY "SET UP" WRITES, through a confirmation, sending `{ apply: true }`
 *      with the same inputs the dry run was checked with.
 *   3. A REFUSAL IS THE ANSWER, not an error: it is worded from its code, the
 *      server's sentence is folded away as technical detail, and Set up stays
 *      off. A control refusal points at the control picker.
 *   4. Nothing to change offers nothing to apply.
 *   5. A VIEWER WHO CANNOT SET IT UP IS TOLD WHY FIRST (#4904): the readiness
 *      notice names the missing permission or marking, and no dry run is sent.
 *   6. STEPS ARE WORDED BY KIND (#4904), a plan by its procedure's title, and
 *      an activation waiting on the risk assessment links to the auditor.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/agents/audit-pilot',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = (en as Record<string, unknown>)[ns] ?? {};
        const t = (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                dict,
            );
            if (typeof v !== 'string') return key;
            return values ? v.replace(/\{(\w+)\}/g, (m, name) => (name in values ? String(values[name]) : m)) : v;
        };
        t.rich = t;
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => mockLocale.current };
});
const mockLocale = { current: 'en' };

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
}));

import { _resetContentTextCache } from '@/lib/content-i18n/use-content-text';
import { AuditPilotClient } from '@/app/t/[tenantSlug]/(app)/agents/audit-pilot/AuditPilotClient';

const PROCEDURES = [
    { id: 'iam.leaver_timeliness', title: 'Leaver timeliness' },
    { id: 'agent.authority_conformance', title: 'Agent authority conformance' },
];

const DRY_RUN = {
    ok: true,
    applied: false,
    agentId: null,
    steps: [
        {
            step: 'register auditor',
            kind: 'REGISTER',
            outcome: 'WOULD_CHANGE',
            detail: 'would register "Pilot auditor (library v1)" as an auditor',
        },
        {
            step: 'activate',
            kind: 'ACTIVATE',
            waitingOn: 'UNSCORED',
            outcome: 'PENDING',
            detail: "UNSCORED: complete the agent's risk assessment in the product",
        },
    ],
};

type Call = { url: string; method?: string; body: unknown };

function mockFetch(answers: unknown[]) {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        // The two control pickers search `/controls` once on mount, after a
        // 250 ms debounce. Answered from the queue, those reads took the
        // set-up's answers whenever the page took longer than that to render,
        // which a loaded CI runner does: the second dry run then received the
        // APPLIED answer and Set up stayed disabled. Only the set-up POSTs read
        // the queue.
        if (init?.method !== 'POST') return { ok: true, json: async () => ({ items: [] }) } as Response;
        const answer = answers.length > 1 ? answers.shift() : answers[0];
        return { ok: true, json: async () => answer } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

const renderPage = () =>
    render(<AuditPilotClient defaultAgentName="Pilot auditor (library v1)" procedures={PROCEDURES} />);

const posts = (calls: Call[]) => calls.filter((c) => c.method === 'POST');

beforeEach(() => {
    jest.clearAllMocks();
    mockLocale.current = 'en';
    _resetContentTextCache();
});

it('opens on a dry run and shows what would happen', async () => {
    const calls = mockFetch([DRY_RUN]);
    renderPage();
    const steps = await screen.findByTestId('audit-pilot-steps');
    expect(posts(calls)[0]).toEqual({ url: '/api/t/acme/admin/agents/audit-pilot', method: 'POST', body: { apply: false } });
    expect(screen.getByTestId('audit-pilot-result')).toHaveTextContent('What the set-up would do');
    expect(steps).toHaveTextContent('Register the auditor');
    expect(steps).toHaveTextContent('Would change');
    expect(steps).toHaveTextContent('Activate the auditor');
    expect(screen.getByTestId('audit-pilot-waiting')).toHaveTextContent('once its risk assessment is complete');
    // Not registered yet, so there is no auditor page to link to.
    expect(screen.queryByTestId('audit-pilot-open-auditor')).toBeNull();
});

it('writes only through the confirmation, with the inputs it was checked with', async () => {
    const applied = { ...DRY_RUN, applied: true, steps: [{ step: 'register auditor', outcome: 'CHANGED', detail: 'registered' }] };
    const calls = mockFetch([DRY_RUN, DRY_RUN, applied]);
    renderPage();
    await screen.findByTestId('audit-pilot-steps');

    fireEvent.change(screen.getByLabelText('Auditor name'), { target: { value: 'Second-line auditor' } });
    fireEvent.click(screen.getByTestId('audit-pilot-check'));
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(posts(calls)[1].body).toEqual({ apply: false, agentName: 'Second-line auditor' });

    await waitFor(() => expect(screen.getByTestId('audit-pilot-apply')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('audit-pilot-apply'));
    expect(posts(calls)).toHaveLength(2);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Set up the pilot' }));

    await waitFor(() => expect(posts(calls)).toHaveLength(3));
    expect(posts(calls)[2].body).toEqual({ apply: true, agentName: 'Second-line auditor' });
    expect(await screen.findByText('What the set-up did')).toBeInTheDocument();
});

it('words a refusal from its code, offers nothing to apply, and points a control refusal at the picker', async () => {
    mockFetch([
        {
            ok: false,
            refusal: 'CONTROL_AMBIGUOUS',
            detail: 'iam.leaver_timeliness maps by A.5.18 to 2 controls (c1, c2); name the control it should run on.',
        },
    ]);
    renderPage();
    const refusal = await screen.findByTestId('audit-pilot-refusal');
    expect(refusal).toHaveTextContent('A procedure matches more than one control.');
    expect(refusal).not.toHaveTextContent('CONTROL_AMBIGUOUS');
    // The server's sentence is kept, folded away as technical detail.
    expect(screen.getByTestId('audit-pilot-refusal-detail')).toHaveTextContent('maps by A.5.18 to 2 controls');
    expect(refusal).toHaveTextContent('Name the control for that procedure above');
    expect(screen.getByTestId('audit-pilot-apply')).toBeDisabled();
    expect(screen.getByTestId('audit-pilot-procedure-iam.leaver_timeliness')).toBeInTheDocument();
});

it('offers nothing to apply when every step is already in place', async () => {
    mockFetch([{ ok: true, applied: false, agentId: 'agt_1', steps: [{ step: 'activate', outcome: 'UNCHANGED', detail: 'ACTIVE' }] }]);
    renderPage();
    expect(await screen.findByTestId('audit-pilot-steps')).toHaveTextContent('In place');
    expect(screen.getByTestId('audit-pilot-apply')).toBeDisabled();
});

it('words a refusal it has no sentence for without echoing the code', async () => {
    mockFetch([{ ok: false, refusal: 'SOMETHING_NEW', detail: 'a newer server said so' }]);
    renderPage();
    const refusal = await screen.findByTestId('audit-pilot-refusal');
    expect(refusal).toHaveTextContent("The set-up can't go ahead.");
    expect(refusal).not.toHaveTextContent('SOMETHING_NEW');
});

it('words a plan by its procedure and links a waiting activation to the auditor', async () => {
    mockFetch([
        {
            ok: true,
            applied: false,
            agentId: 'agt_1',
            steps: [
                {
                    step: 'activate',
                    kind: 'ACTIVATE',
                    waitingOn: 'UNSCORED',
                    outcome: 'PENDING',
                    detail: 'UNSCORED: complete the risk assessment',
                },
                {
                    step: 'plan iam.leaver_timeliness',
                    kind: 'PLAN',
                    procedure: 'iam.leaver_timeliness',
                    outcome: 'WOULD_CHANGE',
                    detail: 'would create and schedule on A.5.18',
                },
            ],
        },
    ]);
    renderPage();
    const steps = await screen.findByTestId('audit-pilot-steps');
    expect(steps).toHaveTextContent('Schedule Leaver timeliness');
    expect(screen.getByTestId('audit-pilot-open-auditor')).toHaveAttribute('href', '/t/acme/agents/agt_1');
    // The procedure's id is not shown beside its title.
    expect(screen.getByTestId('audit-pilot-procedure-iam.leaver_timeliness')).not.toHaveTextContent('iam.leaver_timeliness');
});

it('tells a viewer who cannot set it up why, and sends no dry run', async () => {
    const calls = mockFetch([DRY_RUN]);
    render(
        <AuditPilotClient
            defaultAgentName="Pilot auditor (library v1)"
            procedures={PROCEDURES}
            readiness={{ missingPermissions: ['tests.create'], lineOfDefence: null, ready: false }}
        />,
    );
    const notice = screen.getByTestId('audit-pilot-readiness');
    expect(notice).toHaveTextContent("You can't set up the pilot yet");
    expect(notice).toHaveTextContent('create control test plans');
    expect(notice).toHaveTextContent('Your membership is marked not declared');
    expect(screen.getByTestId('audit-pilot-check')).toBeDisabled();
    expect(screen.getByTestId('audit-pilot-apply')).toBeDisabled();
    expect(screen.queryByTestId('audit-pilot-result')).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(posts(calls)).toHaveLength(0);
});

it('a ready viewer sees no readiness notice', async () => {
    mockFetch([DRY_RUN]);
    render(
        <AuditPilotClient
            defaultAgentName="Pilot auditor (library v1)"
            procedures={PROCEDURES}
            readiness={{ missingPermissions: [], lineOfDefence: 'SECOND', ready: true }}
        />,
    );
    await screen.findByTestId('audit-pilot-steps');
    expect(screen.queryByTestId('audit-pilot-readiness')).toBeNull();
});

it('lists the controls in the reader\'s language, not the stored English (#5996)', async () => {
    // The picker builds its options once per search, so it waits for the
    // names' translations before returning them.
    mockLocale.current = 'bg';
    window.history.pushState({}, '', '/t/acme/agents/audit-pilot');
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/content-translations')) {
            return { ok: true, json: async () => ({ translations: { 'Access rights review': 'Преглед на правата за достъп' } }) } as Response;
        }
        if (url.includes('/controls')) {
            return { ok: true, json: async () => ({ items: [{ id: 'c1', name: 'Access rights review', code: '5.18', annexId: null }] }) } as Response;
        }
        if (init?.method === 'POST') return { ok: true, json: async () => DRY_RUN } as Response;
        return { ok: true, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    renderPage();
    const trigger = (await screen.findByTestId('audit-pilot-procedure-iam.leaver_timeliness')).querySelector('button');
    fireEvent.click(trigger!);
    expect(await screen.findByText('5.18 Преглед на правата за достъп')).toBeInTheDocument();
    expect(screen.queryByText('5.18 Access rights review')).toBeNull();
});
