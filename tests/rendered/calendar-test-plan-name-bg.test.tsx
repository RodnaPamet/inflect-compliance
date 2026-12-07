/**
 * The calendar shows a test plan's stock name in the reader's language, as
 * every page that lists test plans does (`localizedPlanName`). The audit
 * pilot stores its plans' names in English ("Audit procedure: … (…)") because
 * the name is the key a crash-orphaned plan is recognised by; on a Bulgarian
 * calendar the mobile audit found one as an English leak. A plan a person
 * renamed is shown as written.
 */

import React from 'react';
import { render, waitFor, screen } from '@testing-library/react';

const mockBg: Record<string, unknown> = require('../../messages/bg.json');
jest.mock('next-intl', () => {
    const walk = (root: unknown, path: string) =>
        path.split('.').reduce(
            (o: unknown, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, unknown>();
    const make = (ns: string) => {
        const lookup = (key: string) => walk(mockBg, ns ? `${ns}.${key}` : key);
        const t = (key: string, values?: Record<string, unknown>) => {
            const v = lookup(key);
            if (typeof v !== 'string') return key;
            return v.replace(/\{(\w+)\}/g, (m, name) => (values && name in values ? String(values[name]) : m));
        };
        t.has = (key: string) => typeof lookup(key) === 'string';
        return t;
    };
    return {
        useTranslations: (ns = '') => {
            if (!cache.has(ns)) cache.set(ns, make(ns));
            return cache.get(ns);
        },
        useLocale: () => 'bg',
    };
});

let currentSearch = '';
const replaceMock = jest.fn((url: string) => {
    currentSearch = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme-corp' }),
    useRouter: () => ({ replace: replaceMock, push: jest.fn(), refresh: jest.fn() }),
    usePathname: () => '/t/acme-corp/calendar',
    useSearchParams: () => new URLSearchParams(currentSearch),
}));

jest.mock('next-auth/react', () => ({ signOut: jest.fn(), signIn: jest.fn() }));

import { SWRConfig } from 'swr';
import { CalendarClient } from '@/app/t/[tenantSlug]/(app)/calendar/CalendarClient';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';

const STOCK = 'Audit procedure: Leaver timeliness (iam.leaver_timeliness)';
const RENAMED = 'Leaver review, our wording';

const TENANT_CTX = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme-corp',
    tenantName: 'Acme Corp',
    role: 'OWNER' as const,
    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
    appPermissions: getPermissionsForRole('OWNER'),
    modules: { processCanvas: false },
};

const planEvent = (id: string, name: string) => ({
    id: `CONTROL_TEST_PLAN:${id}:control-test-due`,
    type: 'control-test-due',
    category: 'control',
    title: `Test due: ${name}`,
    entityName: name,
    date: '2026-06-12T00:00:00.000Z',
    status: 'scheduled',
    entityType: 'CONTROL_TEST_PLAN',
    entityId: id,
    href: `/t/acme-corp/controls/c1/tests/${id}`,
});

const RESPONSE = {
    events: [planEvent('stock', STOCK), planEvent('renamed', RENAMED)],
    counts: { total: 2, partial: false },
    truncation: { capped: false, sources: [], perSourceLimit: 500, totalCap: 5000, totalCapped: false },
    omittedSources: [],
    failedSources: [],
    todayYmd: '2026-06-10',
    range: { from: '2026-05-25T00:00:00.000Z', to: '2026-07-06T00:00:00.000Z' },
};

const realMatchMedia = window.matchMedia;

beforeEach(() => {
    currentSearch = 'month=2026-06';
    // A phone, so the calendar opens as the agenda list.
    window.matchMedia = ((query: string) => ({
        matches: query.includes('max-width: 767.98px'),
        media: query,
        onchange: null,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        addListener: jest.fn(),
        removeListener: jest.fn(),
        dispatchEvent: jest.fn(),
    })) as unknown as typeof window.matchMedia;
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async (url: string) => ({
        ok: true,
        // The content-translation lookup knows neither name.
        json: async () => (String(url).includes('content-translations') ? { translations: {} } : RESPONSE),
    }));
});
afterEach(() => {
    window.matchMedia = realMatchMedia;
    delete (global as unknown as { fetch?: unknown }).fetch;
});

function bg(path: string): string {
    const v = path.split('.').reduce<unknown>(
        (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
        mockBg,
    );
    if (typeof v !== 'string') throw new Error(`no bg message ${path}`);
    return v;
}

it('shows the pilot’s stock plan name in Bulgarian, and a renamed plan as written', async () => {
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider value={TENANT_CTX}>
                <TooltipProvider>
                    <CalendarClient tenantSlug="acme-corp" />
                </TooltipProvider>
            </TenantProvider>
        </SWRConfig>,
    );
    await waitFor(() => expect(screen.getByTestId('calendar-agenda')).toBeInTheDocument());
    const translated = bg('agentChecks.planName.procedure')
        .replace('{title}', bg('audits.workpaperReviews.procedureName.iam_leaver_timeliness'))
        .replace('{id}', 'iam.leaver_timeliness');
    const agenda = screen.getByTestId('calendar-agenda');
    expect(agenda).toHaveTextContent(translated);
    expect(agenda).not.toHaveTextContent('Audit procedure:');
    expect(agenda).toHaveTextContent(RENAMED);
});
