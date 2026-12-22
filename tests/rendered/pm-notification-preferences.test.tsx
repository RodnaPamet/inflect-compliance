/**
 * The person's own notification preferences in the PM module (Islestone module
 * A12e; Islestone's `tests/rendered/inbox.test.tsx`, its preferences part,
 * same licensor; its owner decision 132), with the copy of both languages over
 * the real reads and writes (only `fetch` is a stand-in): each kind's bell and
 * email as the server says them, a change sent for that kind alone, the bell
 * switched off taking the daily email with it, a cap as a disabled control
 * with its reason, a reset, and a refusal in the server's words.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
/** The copy of either language: `next-intl` is ESM, which jest cannot parse. These messages use only `{name}`. */
jest.mock('next-intl', () => {
    const messages = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, unknown>;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    return {
        useLocale: () => mockLocale,
        useTranslations: (ns: string) => {
            const id = `${mockLocale}:${ns}`;
            const hit = cache.get(id);
            if (hit) return hit;
            const root = messages[mockLocale];
            const t = (key: string, params: Record<string, unknown> = {}) => {
                const v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
                return typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (block, name: string) => (name in params ? String(params[name]) : block)) : key;
            };
            cache.set(id, t);
            return t;
        },
    };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/inbox/notification-preferences',
    useSearchParams: () => new URLSearchParams(),
}));

import { NotificationPreferencesView } from '@/components/pm/inbox/NotificationPreferencesView';
import { PREFERENCE_RULES, PREFERENCE_TYPES, emailChoicesFor, resolveDelivery, type PreferenceCeiling, type PreferenceType, type PreferencesData } from '@/lib/modules/pm/notification-preferences';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

type Stored = Partial<Record<PreferenceType, { inApp: boolean; emailDelivery: 'OFF' | 'IMMEDIATE' | 'DAILY' }>>;
const OPEN: PreferenceCeiling = { emailEnabled: true, mutedInAppTypes: [] };

/** What the server answers, by the resolution it uses. */
const answer = (stored: Stored = {}, ceiling: PreferenceCeiling = OPEN): PreferencesData => ({
    rows: PREFERENCE_TYPES.map((type) => {
        const r = resolveDelivery(type, stored[type] ?? null, ceiling);
        return { type, inApp: r.chosen.inApp, email: r.chosen.email, isDefault: r.isDefault, effectiveInApp: r.inApp, effectiveEmail: r.email, inAppCap: r.inAppCap, emailCap: r.emailCap, emailChoices: emailChoicesFor(type) };
    }),
});

/** Answers every GET with `read`, and a PUT with `write`; records the bodies sent. */
function installFetch(read: PreferencesData, write: { status?: number; body: unknown } = { body: read }): unknown[] {
    const sent: unknown[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toMatch(/\/api\/t\/acme\/pm\/notification-preferences$/);
        const put = init?.method === 'PUT';
        if (put) sent.push(JSON.parse(String(init!.body)));
        const { status = 200, body } = put ? write : { body: read };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return sent;
}

function show(initial: PreferencesData) {
    const moduleRoles = { PM: 'MEMBER' };
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'EDITOR',
                    membershipRole: 'EDITOR',
                    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), moduleRoles as never),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <NotificationPreferencesView initial={initial} />
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}
const row = (type: PreferenceType) => within(screen.getByTestId(`pm-preference-${type}`));

beforeEach(() => {
    mockLocale = 'en';
});

describe('the notification preferences page', () => {
    it('shows every kind with its bell and email, the defaults marked, with no axe violations', async () => {
        installFetch(answer());
        const { container } = show(answer());
        expect(screen.getAllByRole('row')).toHaveLength(PREFERENCE_TYPES.length + 1);
        const assigned = row('PM_WORK_ITEM_ASSIGNED');
        expect(assigned.getByRole('rowheader')).toHaveTextContent('Assigned to you(Default)');
        expect(assigned.getByRole('switch', { name: 'Assigned to you: in the bell' })).toBeChecked();
        expect(assigned.getByRole('combobox', { name: 'Assigned to you: email' })).toHaveTextContent('At once');
        expect(assigned.queryByRole('button', { name: /use the default/ })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('sends one kind alone, and shows what the server answers', async () => {
        const after = answer({ PM_WORK_ITEM_ASSIGNED: { inApp: false, emailDelivery: 'IMMEDIATE' } });
        const sent = installFetch(answer(), { body: after });
        show(answer());
        fireEvent.click(row('PM_WORK_ITEM_ASSIGNED').getByRole('switch'));
        await waitFor(() => expect(sent).toEqual([{ rows: [{ type: 'PM_WORK_ITEM_ASSIGNED', inApp: false, email: 'IMMEDIATE' }] }]));
        expect(await screen.findByText('Preferences saved')).toBeInTheDocument();
        await waitFor(() => expect(row('PM_WORK_ITEM_ASSIGNED').getByRole('switch')).not.toBeChecked());
        expect(row('PM_WORK_ITEM_ASSIGNED').getByRole('button', { name: 'Assigned to you: use the default' })).toBeInTheDocument();
    });

    it('takes the daily email off with the bell it reads from, and not for due dates', async () => {
        const sent = installFetch(answer());
        show(answer());
        expect(PREFERENCE_RULES.PM_WORK_ITEM_WATCH_UPDATE.default.email).toBe('DAILY');
        fireEvent.click(row('PM_WORK_ITEM_WATCH_UPDATE').getByRole('switch'));
        await waitFor(() => expect(sent).toEqual([{ rows: [{ type: 'PM_WORK_ITEM_WATCH_UPDATE', inApp: false, email: 'OFF' }] }]));
        await waitFor(() => expect(row('PM_WORK_ITEM_DUE').getByRole('switch')).toBeEnabled());
        fireEvent.click(row('PM_WORK_ITEM_DUE').getByRole('switch'));
        await waitFor(() => expect(sent[1]).toEqual({ rows: [{ type: 'PM_WORK_ITEM_DUE', inApp: false, email: 'DAILY' }] }));
    });

    it("shows the workspace's caps as disabled controls with the reason", async () => {
        const capped = answer({}, { emailEnabled: false, mutedInAppTypes: ['PM_WORK_ITEM_MENTIONED'] });
        installFetch(capped);
        show(capped);
        await act(async () => {});
        const mentioned = row('PM_WORK_ITEM_MENTIONED');
        expect(mentioned.getByRole('switch')).toBeDisabled();
        expect(mentioned.getByRole('switch')).not.toBeChecked();
        expect(mentioned.getByText('Turned off for the whole workspace by an admin.')).toBeInTheDocument();
        expect(mentioned.getByRole('combobox')).toBeDisabled();
        expect(mentioned.getByText('Email is turned off for the whole workspace by an admin.')).toBeInTheDocument();
        expect(row('PM_WORK_ITEM_ASSIGNED').getByRole('switch')).toBeEnabled();
    });

    it('returns a kind to its default', async () => {
        const chosen = answer({ PM_WORK_ITEM_DUE: { inApp: true, emailDelivery: 'OFF' } });
        const sent = installFetch(chosen, { body: answer() });
        show(chosen);
        fireEvent.click(row('PM_WORK_ITEM_DUE').getByRole('button', { name: 'Due dates: use the default' }));
        await waitFor(() => expect(sent).toEqual([{ rows: [{ type: 'PM_WORK_ITEM_DUE', reset: true }] }]));
    });

    it("says a refusal in the server's words, in Bulgarian too", async () => {
        mockLocale = 'bg';
        installFetch(answer(), { status: 403, body: { error: { code: 'FORBIDDEN', message: 'Вече не сте член.' } } });
        show(answer());
        expect(row('PM_WORK_ITEM_MENTIONED').getByRole('rowheader')).toHaveTextContent('Споменаха ви(По подразбиране)');
        fireEvent.click(row('PM_WORK_ITEM_MENTIONED').getByRole('switch', { name: 'Споменаха ви: при камбанката' }));
        expect(await screen.findByText('Вече не сте член.')).toBeInTheDocument();
    });
});
