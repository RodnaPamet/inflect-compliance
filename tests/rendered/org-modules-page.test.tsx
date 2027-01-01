/**
 * THE ORGANIZATION'S MODULES PAGE OFFERS WHAT THE SERVER WOULD DO, AND ASKS
 * BEFORE IT TAKES A MODULE AWAY (Inflect Business P12.3a).
 *
 *   1. Plans: each offer with its subscription's status, dates and seats; an
 *      owner is offered "Start trial" exactly where the server's refusal is
 *      null and no plan exists; an admin is told only an owner can; a refused
 *      offer reads the refusal in the page's own words; a held payment says so.
 *      Paid checkout off and a self-hosted installation each say so.
 *   2. The trial dialog sends the offer and ONE command id per opening, kept
 *      across a retry after a refusal; success refreshes the page and says so.
 *      With checkout on, an owner is offered "Buy by card" exactly where the
 *      server's checkout refusal is null, the dialog sends the offer and the
 *      seats and goes to the address the server answers; "Manage payment" stands
 *      at a plan that a card pays for, with checkout off too.
 *   3. Workspaces: a switch per granted module per workspace, on unless the
 *      workspace opted out. Switching off asks first, naming the module and
 *      the workspace, and cancelling sends nothing; switching on saves at once;
 *      a refused save shows the server's sentence under that workspace.
 *   4. The page refuses a member who cannot manage modules, before any read,
 *      and otherwise renders the plans, the seats (org-module-seats.test.tsx)
 *      and the switches.
 */
import * as React from 'react';
import { render, screen, within, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { formatDate } from '@inflect/ui/lib/format-date';

jest.setTimeout(60_000);

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const resolve = (path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const PLURAL = /\{(\w+),\s*plural,((?:\s*(?:=\d+|one|other)\s*\{[^{}]*\})+)\s*\}/g;
    const OPTION = /(=\d+|one|other)\s*\{([^{}]*)\}/g;
    const format = (str: string, params?: Record<string, unknown>) =>
        str
            .replace(PLURAL, (block: string, name: string, options: string) => {
                if (!params || !(name in params)) return block;
                const n = Number(params[name]);
                const forms = new Map<string, string>();
                for (const m of options.matchAll(OPTION)) forms.set(m[1], m[2]);
                const body = forms.get(`=${n}`) ?? (n === 1 ? forms.get('one') : undefined) ?? forms.get('other');
                return body === undefined ? block : body.split('#').join(String(n));
            })
            .replace(/\{(\w+)\}/g, (m: string, name: string) => (params && name in params ? String(params[name]) : m));
    const make = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        const v = resolve(`${ns}.${key}`);
        return typeof v === 'string' ? format(v, params) : key;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/acme/modules',
    useSearchParams: () => new URLSearchParams(),
    notFound: () => {
        throw new Error('NOT_FOUND');
    },
}));

jest.mock('@/lib/org-context-provider', () => {
    const apiUrl = (path: string) => `/api/org/acme${path.startsWith('/') ? path : `/${path}`}`;
    return {
        useOrgApiUrl: () => apiUrl,
        useOrgContext: () => ({ orgName: 'Acme Group', orgSlug: 'acme' }),
    };
});

const mockCtx: { permissions: { canManageModules: boolean } } = { permissions: { canManageModules: true } };
jest.mock('@/app-layer/context', () => ({
    getOrgCtx: jest.fn(async () => ({ requestId: 'r', userId: 'u', organizationId: 'o', orgSlug: 'acme', ...mockCtx })),
}));
const mockGetOrgModuleSettings = jest.fn();
jest.mock('@/app-layer/usecases/org-module-grants', () => ({
    getOrgModuleSettings: (...a: unknown[]) => mockGetOrgModuleSettings(...a),
}));
const mockReadPlans = jest.fn();
jest.mock('@/app-layer/usecases/module-subscriptions', () => ({
    readModulePlansForOrganization: (...a: unknown[]) => mockReadPlans(...a),
}));
const mockListSeats = jest.fn();
jest.mock('@/app-layer/usecases/module-seats', () => ({
    listOrganizationModuleSeats: (...a: unknown[]) => mockListSeats(...a),
}));
jest.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
    getLocale: async () => 'en',
}));
jest.mock('@/app/org/[orgSlug]/(app)/_components/OrgForbiddenPage', () => ({
    OrgForbiddenPage: ({ message }: { message: string }) => <div data-testid="org-forbidden">{message}</div>,
}));

import OrgModulesPage from '@/app/org/[orgSlug]/(app)/modules/page';
import { ModulePlansSection } from '@/app/org/[orgSlug]/(app)/modules/ModulePlansSection';
import { WorkspaceModuleSwitches } from '@/app/org/[orgSlug]/(app)/modules/WorkspaceModuleSwitches';
import type { OrganizationModulePlansView, ModuleOfferPlanView } from '@/app-layer/usecases/module-subscriptions';
import type { OrgModuleSettings } from '@/app-layer/usecases/org-module-grants';

type Words = Record<string, string>;
const EN = (
    require('../../messages/en.json') as {
        org: {
            modules: {
                plans: Words & { trialRefusal: Words; status: Words };
                terms: { access: Words };
                trial: Words;
                buy: Words;
                switches: Words & { confirmOff: Words };
            };
        };
    }
).org.modules;

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];

function stubFetch(answer: (call: Call, n: number) => { ok: boolean; body: unknown }): void {
    calls = [];
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
        calls.push(call);
        const a = answer(call, calls.length);
        return { ok: a.ok, json: async () => a.body };
    }) as unknown as typeof fetch;
}

afterEach(() => {
    cleanup();
    mockRefresh.mockClear();
    delete (globalThis as { fetch?: unknown }).fetch;
});

function offer(o: ModuleOfferPlanView['offer'], over: Partial<ModuleOfferPlanView> = {}): ModuleOfferPlanView {
    const modules = o === 'BUSINESS' ? ['CRM', 'ERP'] : [o];
    return { offer: o, modules: modules as ModuleOfferPlanView['modules'], subscription: null, trialRefusal: null, checkoutRefusal: null, freeUntil: null, paidByCard: false, ...over };
}

function plans(over: Partial<OrganizationModulePlansView> = {}): OrganizationModulePlansView {
    return {
        organizationSlug: 'acme',
        billingMode: 'SAAS',
        paidCheckout: 'OFF',
        canStartTrials: true,
        canPay: true,
        trial: { trialDays: 30, graceDays: 7 },
        granted: ['CRM', 'ERP'],
        offers: [offer('CRM'), offer('ERP'), offer('BUSINESS')],
        terms: [
            { module: 'CRM', access: 'NONE', phase: 'NO_SUBSCRIPTION', seats: null, decidedBy: [], exportOpen: false },
        ],
        ...over,
    };
}

describe('plans', () => {
    it('offers an owner a trial exactly where the server would start one, and says paid checkout is off', () => {
        render(
            <ModulePlansSection
                plans={plans({
                    offers: [
                        offer('CRM'),
                        offer('ERP', { trialRefusal: 'NOT_GRANTED' }),
                        offer('BUSINESS', { trialRefusal: 'ALREADY_SUBSCRIBED' }),
                    ],
                })}
            />,
        );
        expect(screen.getByTestId('org-module-plans-checkout-off')).toHaveTextContent(EN.plans.checkoutOff);
        expect(document.getElementById('org-module-plan-CRM-trial')).not.toBeNull();
        expect(document.getElementById('org-module-plan-ERP-trial')).toBeNull();
        expect(document.getElementById('org-module-plan-BUSINESS-trial')).toBeNull();
        expect(screen.getByTestId('org-module-plan-ERP-refusal')).toHaveTextContent(EN.plans.trialRefusal.NOT_GRANTED);
        expect(screen.getByTestId('org-module-plan-BUSINESS-refusal')).toHaveTextContent(
            EN.plans.trialRefusal.ALREADY_SUBSCRIBED,
        );
        expect(screen.getByTestId('org-module-term-CRM')).toHaveAttribute('data-access', 'NONE');
        expect(screen.getByTestId('org-module-term-CRM')).toHaveTextContent(EN.terms.access.NONE);
    });

    it('offers no trial of a module held in full with no plan, and says why', () => {
        render(<ModulePlansSection plans={plans({ offers: [offer('PM', { trialRefusal: 'HELD_WITHOUT_PLAN' })] })} />);
        expect(document.getElementById('org-module-plan-PM-trial')).toBeNull();
        expect(screen.getByTestId('org-module-plan-PM-refusal')).toHaveTextContent(EN.plans.trialRefusal.HELD_WITHOUT_PLAN);
    });

    it('says that such a module needs no plan, not that there is none to buy, beside its plan on the same page', () => {
        const term: OrganizationModulePlansView['terms'][number] = { module: 'PM', access: 'FULL', phase: 'NOT_GOVERNED', seats: null, decidedBy: [], exportOpen: false };
        render(<ModulePlansSection plans={plans({ offers: [offer('PM', { trialRefusal: 'HELD_WITHOUT_PLAN' })], terms: [term] })} />);
        expect(screen.getByTestId('org-module-plans')).toHaveTextContent('Islestone');
        expect(screen.getByTestId('org-module-term-PM')).toHaveTextContent('No plan needed');
        expect(screen.getByTestId('org-module-plans')).not.toHaveTextContent(/not sold/i);
    });

    it('tells an admin only an owner starts a trial, and offers none', () => {
        render(<ModulePlansSection plans={plans({ canStartTrials: false })} />);
        expect(document.getElementById('org-module-plan-CRM-trial')).toBeNull();
        expect(screen.getByTestId('org-module-plan-CRM-owner-only')).toHaveTextContent(EN.plans.ownerOnly);
    });

    it('shows a subscription with its status, dates, seats and a held payment, and offers no trial for it', () => {
        render(
            <ModulePlansSection
                plans={plans({
                    offers: [
                        offer('CRM', {
                            trialRefusal: 'ALREADY_SUBSCRIBED',
                            subscription: {
                                offer: 'CRM',
                                status: 'PAST_DUE',
                                provider: 'OPERATOR',
                                seats: 5,
                                trialEndsAt: null,
                                graceEndsAt: '2026-12-30T00:00:00.000Z',
                                endedAt: null,
                                exportUntil: null,
                                paymentHeldSince: '2026-12-18T00:00:00.000Z',
                                lastEventAt: '2026-12-18T00:00:00.000Z',
                                version: 3,
                            },
                        }),
                    ],
                })}
            />,
        );
        const row = screen.getByTestId('org-module-plan-CRM');
        expect(row).toHaveAttribute('data-status', 'PAST_DUE');
        expect(row).toHaveTextContent(EN.plans.status.PAST_DUE);
        expect(row).toHaveTextContent('5 seats');
        expect(row).toHaveTextContent('Full use continues until');
        expect(screen.getByTestId('org-module-plan-CRM-payment-held')).toBeInTheDocument();
        expect(document.getElementById('org-module-plan-CRM-trial')).toBeNull();
        expect(screen.queryByTestId('org-module-plan-CRM-refusal')).toBeNull();
    });

    it('says a self-hosted installation needs no plan', () => {
        render(<ModulePlansSection plans={plans({ billingMode: 'SELFHOSTED' })} />);
        expect(screen.getByTestId('org-module-plans-self-hosted')).toHaveTextContent(EN.plans.selfHosted);
        expect(screen.queryByTestId('org-module-plans-checkout-off')).toBeNull();
    });
});

describe('the trial dialog', () => {
    it('sends the offer and one command id per opening, kept across a retry, then refreshes', async () => {
        const user = userEvent.setup();
        stubFetch((_call, n) =>
            n === 1
                ? { ok: false, body: { error: { code: 'CONFLICT', message: 'Trial refused for now' } } }
                : { ok: true, body: { result: { offer: 'CRM', duplicate: false, subscription: null } } },
        );
        render(<ModulePlansSection plans={plans()} />);
        await user.click(document.getElementById('org-module-plan-CRM-trial') as HTMLElement);

        const dialog = await screen.findByTestId('org-module-trial-dialog');
        expect(dialog).toHaveTextContent('The trial runs for 30 days. Full use then continues for 7 more days');
        expect(dialog).toHaveTextContent(EN.trial.paymentNote);
        // Nothing is sent while the person reads.
        expect(calls).toEqual([]);

        await user.click(document.getElementById('org-module-trial-submit') as HTMLElement);
        expect(await screen.findByTestId('org-module-trial-error')).toHaveTextContent('Trial refused for now');
        await user.click(document.getElementById('org-module-trial-submit') as HTMLElement);

        expect(calls).toHaveLength(2);
        const [first, second] = calls as Array<{ url: string; method: string; body: { offer: string; commandId: string } }>;
        expect(first.url).toBe('/api/org/acme/module-plans/trials');
        expect(first.method).toBe('POST');
        expect(first.body.offer).toBe('CRM');
        expect(first.body.commandId).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
        // The retry is the same command, so the server can answer it as one.
        expect(second.body).toEqual(first.body);

        expect(await screen.findByTestId('org-module-plans-trial-started')).toHaveTextContent(
            'The CRM trial has started.',
        );
        expect(mockRefresh).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('org-module-trial-dialog')).toBeNull();
    });

    it('a new opening is a new command', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: false, body: { error: { code: 'CONFLICT', message: 'No' } } }));
        render(<ModulePlansSection plans={plans()} />);
        await user.click(document.getElementById('org-module-plan-CRM-trial') as HTMLElement);
        await user.click(document.getElementById('org-module-trial-submit') as HTMLElement);
        await screen.findByTestId('org-module-trial-error');
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: EN.trial.cancel }));
        await user.click(document.getElementById('org-module-plan-CRM-trial') as HTMLElement);
        await user.click(document.getElementById('org-module-trial-submit') as HTMLElement);
        await screen.findByTestId('org-module-trial-error');
        const ids = (calls as Array<{ body: { commandId: string } }>).map((c) => c.body.commandId);
        expect(ids).toHaveLength(2);
        expect(ids[0]).not.toBe(ids[1]);
    });
});

describe('paying by card', () => {
    const paying = (over: Partial<OrganizationModulePlansView> = {}) => plans({ paidCheckout: 'AVAILABLE', ...over });
    // jsdom does not navigate: it reports the attempt, which is what is read here.
    let left: jest.SpyInstance;
    beforeEach(() => {
        left = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => left.mockRestore());

    it('is offered nowhere while checkout is off', () => {
        render(<ModulePlansSection plans={plans()} />);
        expect(document.getElementById('org-module-plan-CRM-buy')).toBeNull();
        expect(document.getElementById('org-module-plan-CRM-payment')).toBeNull();
    });

    it('is offered to an owner exactly where the server would open the payment page', () => {
        const offers = [offer('CRM'), offer('ERP', { checkoutRefusal: 'NOT_BY_CARD' }), offer('BUSINESS', { checkoutRefusal: 'PAID_BY_CARD' })];
        const { unmount } = render(<ModulePlansSection plans={paying({ offers })} />);
        expect(document.getElementById('org-module-plan-CRM-buy')).not.toBeNull();
        expect(document.getElementById('org-module-plan-ERP-buy')).toBeNull();
        expect(document.getElementById('org-module-plan-BUSINESS-buy')).toBeNull();
        expect(screen.queryByTestId('org-module-plans-checkout-off')).toBeNull();
        unmount();
        render(<ModulePlansSection plans={paying({ offers, canPay: false })} />);
        expect(document.getElementById('org-module-plan-CRM-buy')).toBeNull();
    });

    const seats = [
        { module: 'CRM' as const, claimed: 2, reserved: 0 },
        { module: 'ERP' as const, claimed: 3, reserved: 1 },
    ];

    it('starts at the seats given and held, warns below the given ones, and shows the server’s refusal', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: false, body: { error: { code: 'CONFLICT', message: 'Paid already' } } }));
        render(<ModulePlansSection plans={paying()} seats={seats} />);
        await user.click(document.getElementById('org-module-plan-BUSINESS-buy') as HTMLElement);
        const dialog = await screen.findByTestId('org-module-buy-dialog');
        const field = within(dialog).getByRole('spinbutton');
        expect(field).toHaveValue('4');
        expect(dialog).toHaveTextContent('Everyone who uses CRM · ERP needs a seat.');
        expect(dialog).toHaveTextContent('3 seats are given now.');
        const fewer = within(dialog).getByRole('button', { name: EN.buy.fewer });
        // One seat fewer is the one held for an invitation: nobody loses the module.
        await user.click(fewer);
        expect(screen.queryByTestId('org-module-buy-too-few')).toBeNull();
        await user.click(fewer);
        // Said to a screen reader as it appears.
        expect(within(dialog).getByRole('status')).toHaveTextContent(EN.buy.tooFew);
        // Nothing is sent while the person chooses.
        expect(calls).toEqual([]);

        await user.click(document.getElementById('org-module-buy-submit') as HTMLElement);
        expect(await screen.findByTestId('org-module-buy-error')).toHaveTextContent('Paid already');
        expect(calls).toEqual([{ url: '/api/org/acme/module-plans/checkout', method: 'POST', body: { offer: 'BUSINESS', seats: 2 } }]);
        // The plans behind the dialog are no longer as they were shown.
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('says after which day the first charge comes, where free days are left', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: true, body: {} }));
        const offers = [offer('CRM', { freeUntil: '2027-01-20T09:00:00.000Z' }), offer('ERP')];
        render(<ModulePlansSection plans={paying({ offers })} />);
        await user.click(document.getElementById('org-module-plan-CRM-buy') as HTMLElement);
        const free = await screen.findByTestId('org-module-buy-free');
        expect(free).toHaveTextContent(EN.buy.free.replace('{date}', formatDate(new Date('2027-01-20T09:00:00.000Z'))));
        await user.click(within(screen.getByTestId('org-module-buy-dialog').closest('[role=dialog]') as HTMLElement).getByRole('button', { name: EN.buy.cancel }));

        await user.click(document.getElementById('org-module-plan-ERP-buy') as HTMLElement);
        await screen.findByTestId('org-module-buy-dialog');
        expect(screen.queryByTestId('org-module-buy-free')).toBeNull();
    });

    it('sends whole seats, whatever is typed', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: false, body: { error: { code: 'CONFLICT', message: 'Paid already' } } }));
        render(<ModulePlansSection plans={paying()} />);
        await user.click(document.getElementById('org-module-plan-CRM-buy') as HTMLElement);
        const dialog = await screen.findByTestId('org-module-buy-dialog');
        const field = within(dialog).getByRole('spinbutton');
        await user.clear(field);
        await user.type(field, '2.6');
        await user.click(document.getElementById('org-module-buy-submit') as HTMLElement);
        await screen.findByTestId('org-module-buy-error');
        expect(calls[0].body).toEqual({ offer: 'CRM', seats: 3 });
    });

    it('stays open while it asks for the page, and is free again when the back button brings it back', async () => {
        const user = userEvent.setup();
        let answer: () => void = () => undefined;
        global.fetch = jest.fn(() => new Promise((resolve) => (answer = () => resolve({ ok: true, status: 200, json: async () => ({ url: 'https://pay.example.test/session' }) })))) as unknown as typeof fetch;
        render(<ModulePlansSection plans={paying()} />);
        await user.click(document.getElementById('org-module-plan-CRM-buy') as HTMLElement);
        await screen.findByTestId('org-module-buy-dialog');
        const submit = document.getElementById('org-module-buy-submit') as HTMLButtonElement;
        await user.click(submit);
        await user.keyboard('{Escape}');
        expect(screen.getByTestId('org-module-buy-dialog')).toBeInTheDocument();
        answer();
        await waitFor(() => expect(left).toHaveBeenCalled());
        expect(submit).toBeDisabled();
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        await waitFor(() => expect(submit).toBeEnabled());
    });

    it('goes to the page the server answers, and shows no error on the way', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: true, body: { url: 'https://pay.example.test/session' } }));
        render(<ModulePlansSection plans={paying()} />);
        await user.click(document.getElementById('org-module-plan-CRM-buy') as HTMLElement);
        await screen.findByTestId('org-module-buy-dialog');
        await user.click(document.getElementById('org-module-buy-submit') as HTMLElement);
        await waitFor(() => expect(left).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('navigation') })));
        expect(calls[0].body).toEqual({ offer: 'CRM', seats: 1 });
        expect(screen.queryByTestId('org-module-buy-error')).toBeNull();
    });

    it('is managed at Stripe for a plan that a card pays for, while nothing can be bought too', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: false, body: { error: { code: 'CONFLICT', message: 'No card pays' } } }));
        render(<ModulePlansSection plans={plans({ offers: [offer('CRM', { paidByCard: true, checkoutRefusal: 'PAID_BY_CARD' }), offer('ERP')] })} />);
        expect(document.getElementById('org-module-plan-ERP-payment')).toBeNull();
        await user.click(document.getElementById('org-module-plan-CRM-payment') as HTMLElement);
        expect(await screen.findByTestId('org-module-plans-portal-error')).toHaveTextContent('No card pays');
        expect(calls).toEqual([{ url: '/api/org/acme/module-plans/portal', method: 'POST', body: undefined }]);
    });

    it('coming back from a payment says so once: a reload does not say it again', () => {
        window.history.replaceState(null, '', '/org/acme/modules?payment=done');
        render(<ModulePlansSection plans={paying()} paymentDone />);
        expect(screen.getByTestId('org-module-plans-payment-done')).toHaveTextContent(EN.plans.paymentDone);
        expect(window.location.pathname + window.location.search).toBe('/org/acme/modules');
    });
});

function settings(over: Partial<OrgModuleSettings> = {}): OrgModuleSettings {
    return {
        mode: 'EXPLICIT',
        granted: ['CRM', 'ERP'],
        workspaces: [
            { tenantSlug: 'north', name: 'North', optedOut: [] },
            { tenantSlug: 'south', name: 'South', optedOut: ['ERP'] },
        ],
        canManage: true,
        ...over,
    };
}

describe('workspace module switches', () => {
    it('shows a switch per granted module, on unless the workspace opted out', () => {
        render(<WorkspaceModuleSwitches initial={settings()} />);
        expect(screen.getByTestId('org-module-switch-north-CRM')).toBeChecked();
        expect(screen.getByTestId('org-module-switch-north-ERP')).toBeChecked();
        expect(screen.getByTestId('org-module-switch-south-CRM')).toBeChecked();
        expect(screen.getByTestId('org-module-switch-south-ERP')).not.toBeChecked();
        // A module the organization was not granted has no switch.
        expect(screen.queryByTestId('org-module-switch-north-PM')).toBeNull();
    });

    it('switching a module off asks first, naming it and the workspace; cancelling sends nothing', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: true, body: { result: { changed: true } } }));
        render(<WorkspaceModuleSwitches initial={settings()} />);

        await user.click(screen.getByTestId('org-module-switch-north-CRM'));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('Switch CRM off for North?');
        expect(dialog).toHaveTextContent('People in North lose CRM at once. Nothing is deleted');
        expect(calls).toEqual([]);

        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(calls).toEqual([]);
        expect(screen.getByTestId('org-module-switch-north-CRM')).toBeChecked();

        await user.click(screen.getByTestId('org-module-switch-north-CRM'));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: EN.switches.confirmOff.confirm }));
        expect(calls).toEqual([
            { url: '/api/org/acme/modules', method: 'PUT', body: { tenantSlug: 'north', module: 'CRM', optedOut: true } },
        ]);
        expect(await screen.findByTestId('org-module-switch-north-CRM')).not.toBeChecked();
    });

    it('switching a module back on saves at once', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: true, body: { result: { changed: true } } }));
        render(<WorkspaceModuleSwitches initial={settings()} />);
        await user.click(screen.getByTestId('org-module-switch-south-ERP'));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(calls).toEqual([
            { url: '/api/org/acme/modules', method: 'PUT', body: { tenantSlug: 'south', module: 'ERP', optedOut: false } },
        ]);
        expect(await screen.findByTestId('org-module-switch-south-ERP')).toBeChecked();
    });

    it('a refused save shows the server\'s sentence under that workspace and keeps the state', async () => {
        const user = userEvent.setup();
        stubFetch(() => ({ ok: false, body: { error: { code: 'FORBIDDEN', message: 'Not yours to change' } } }));
        render(<WorkspaceModuleSwitches initial={settings()} />);
        await user.click(screen.getByTestId('org-module-switch-south-ERP'));
        const row = screen.getByTestId('org-module-switches-south');
        expect(await within(row).findByText('Not yours to change')).toBeInTheDocument();
        expect(screen.getByTestId('org-module-switch-south-ERP')).not.toBeChecked();
        expect(within(screen.getByTestId('org-module-switches-north')).queryByText('Not yours to change')).toBeNull();
    });

    it('says when the organization holds no module', () => {
        render(<WorkspaceModuleSwitches initial={settings({ granted: [] })} />);
        expect(screen.getByTestId('org-module-switches-no-grants')).toHaveTextContent(EN.switches.grantsMissing);
        expect(screen.queryByTestId('org-module-switch-north-CRM')).toBeNull();
    });
});

describe('the page', () => {
    afterEach(() => {
        mockGetOrgModuleSettings.mockReset();
        mockReadPlans.mockReset();
        mockListSeats.mockReset();
        mockCtx.permissions.canManageModules = true;
    });

    it('refuses a member who cannot manage modules, before any read', async () => {
        mockCtx.permissions.canManageModules = false;
        render(await OrgModulesPage({ params: Promise.resolve({ orgSlug: 'acme' }) }));
        expect(screen.getByTestId('org-forbidden')).toHaveTextContent('forbiddenMessage');
        expect(mockGetOrgModuleSettings).not.toHaveBeenCalled();
        expect(mockReadPlans).not.toHaveBeenCalled();
        expect(mockListSeats).not.toHaveBeenCalled();
    });

    it('renders the plans, the seats and the workspace switches for an owner or admin', async () => {
        mockGetOrgModuleSettings.mockResolvedValue(settings());
        mockReadPlans.mockResolvedValue(plans());
        mockListSeats.mockResolvedValue({
            modules: [{ module: 'CRM', granted: true, access: 'FULL', seats: 3, claimed: 0, reserved: 0 }],
            seats: [],
            truncated: false,
            canManage: true,
        });
        render(await OrgModulesPage({ params: Promise.resolve({ orgSlug: 'acme' }) }));
        expect(screen.getByTestId('org-modules-page')).toBeInTheDocument();
        expect(screen.getByTestId('org-module-plans')).toBeInTheDocument();
        expect(screen.getByTestId('org-module-seats')).toBeInTheDocument();
        expect(screen.getByTestId('org-module-switches')).toBeInTheDocument();
    });
});
