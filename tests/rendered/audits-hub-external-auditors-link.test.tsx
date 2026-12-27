/** @jest-environment jsdom */

/**
 * #6045 (auditor step 16) — the Audits hub links to Admin → External
 * auditors, which replaced the retired auditor list, and offers that link only
 * to somebody the pane's own gate admits: an Owner or Admin membership holding
 * admin.view and admin.members. Everybody else is offered no link, so nobody is
 * sent to a page that would refuse them; and the old list's link is gone.
 */

import * as React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('sonner', () => ({
    Toaster: () => null,
    toast: Object.assign((m: string) => m, {
        custom: jest.fn(), dismiss: jest.fn(), success: jest.fn(),
        error: jest.fn(), warning: jest.fn(), info: jest.fn(),
        message: jest.fn(), loading: jest.fn(),
    }),
}));

// The repo-wide next-intl mock returns a fresh `t` per render, which loops any
// component whose effects depend on it. Real next-intl memoises; so does this.
jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json');
    const lookup = (ns: string, key: string) =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const cache = new Map<string, unknown>();
    const makeT = (ns: string) => {
        const t = (key: string, params?: Record<string, unknown>) => {
            const val = lookup(ns, key);
            const str = typeof val === 'string' ? val : key;
            return params
                ? str.replace(/\{(\w+)(?:, number)?\}/g, (m, n) =>
                    Object.prototype.hasOwnProperty.call(params, n) ? String(params[n]) : m)
                : str;
        };
        t.rich = t; t.markup = t; t.raw = (k: string) => lookup(ns, k);
        t.has = (k: string) => lookup(ns, k) !== undefined;
        return t;
    };
    return {
        useTranslations: (ns = '') => {
            if (!cache.has(ns)) cache.set(ns, makeT(ns));
            return cache.get(ns);
        },
        useLocale: () => 'en',
        useFormatter: () => ({ dateTime: String, number: String, relativeTime: String, list: (l: string[]) => l.join(', ') }),
        NextIntlClientProvider: ({ children }: { children: React.ReactNode }) => children,
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: () => null,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

let currentSearch = new URLSearchParams();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({
        push: jest.fn(), replace: jest.fn(), back: jest.fn(),
        refresh: jest.fn(), prefetch: jest.fn(),
    }),
    usePathname: () => '/t/acme/audits',
    useSearchParams: () => currentSearch,
    useSelectedLayoutSegment: () => null,
    useSelectedLayoutSegments: () => [],
    notFound: jest.fn(),
    redirect: jest.fn(),
}));

import { SWRConfig } from 'swr';
import { toast } from 'sonner';
import { AuditsClient } from '@/app/t/[tenantSlug]/(app)/audits/AuditsClient';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { getPermissionsForRole } from '@/lib/permissions';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';

type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'READER' | 'AUDITOR';

let edition: 'AUDIT' | undefined;
function tenantCtx(role: Role, membershipRole: Role = role) {
    const canWrite = role !== 'READER' && role !== 'AUDITOR';
    return {
        userId: 'user-1',
        tenantId: 'tenant-1',
        tenantSlug: 'acme',
        tenantName: 'Acme',
        role,
        membershipRole,
        permissions: { canRead: true, canWrite, canAdmin: false, canAudit: false, canExport: true },
        appPermissions: getPermissionsForRole(role),
        modules: { processCanvas: false },
        ...(edition ? { edition } : {}),
    };
}

const LIST_ROW = {
    id: 'audit-1',
    title: 'Q3 internal audit',
    status: 'PLANNED',
    _count: { checklist: 1, findings: 1 },
};

let detail: Record<string, unknown>;

function freshDetail() {
    return {
        id: 'audit-1',
        title: 'Q3 internal audit',
        status: 'PLANNED',
        auditScope: 'Access management',
        auditors: 'Jane Auditor, Raj Reviewer',
        checklist: [
            { id: 'item-1', prompt: 'Verify A.5.1 — policies exist', result: 'NOT_TESTED', notes: null },
        ],
        findings: [{ id: 'f-1', title: 'Stale access reviews', severity: 'HIGH' }],
    };
}


const fetchMock = jest.fn();
/** The list GET's answer — a test can model an empty or a capped list. */
let listResponse: { rows: unknown[]; truncated: boolean };
/** The audit-cycle list — the page's only narrowing control is its picker. */
let cyclesResponse: unknown[];
/** The framework catalogue (`GET /frameworks`): key + display name. */
let frameworksResponse: unknown[];
/** Set by a test to make every PUT answer with this status and body. */
let putRefusal: { status: number; body: unknown } | null;

beforeEach(() => {
    edition = undefined;
    currentSearch = new URLSearchParams();
    detail = freshDetail();
    listResponse = { rows: [LIST_ROW], truncated: false };
    cyclesResponse = [];
    putRefusal = null;
    frameworksResponse = [];
    (toast.error as jest.Mock).mockClear();
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        const u = String(url);
        if (init?.method === 'PUT') {
            if (putRefusal) {
                const { status, body } = putRefusal;
                return Promise.resolve({ ok: false, status, json: async () => body } as Response);
            }
            return Promise.resolve({ ok: true, json: async () => ({ success: true }) } as Response);
        }
        if (/\/audits\/audit-1$/.test(u)) return Promise.resolve({ ok: true, json: async () => detail } as Response);
        if (u.includes('/audits/cycles')) return Promise.resolve({ ok: true, json: async () => cyclesResponse } as Response);
        if (u.includes('/frameworks')) return Promise.resolve({ ok: true, json: async () => frameworksResponse } as Response);
        return Promise.resolve({ ok: true, json: async () => listResponse } as Response);
    });
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
});

async function flush() {
    await act(async () => {
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    });
}

async function renderHub(role: Role, initialAudits: unknown[] = [LIST_ROW], membershipRole: Role = role) {
    // A fresh SWR cache per render: the list key is the same in every test,
    // and a cache shared across tests would hand one test the last one's rows.
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider value={tenantCtx(role, membershipRole)}>
                <AuditsClient
                    initialAudits={initialAudits as never}
                    tenantSlug="acme"
                    hasNis2={false}
                    canWrite={tenantCtx(role).permissions.canWrite}
                    // As the page computes them (#6035): the fieldwork floor,
                    // and for the Finding button `findings.create` too.
                    mayDoFieldwork={mayDoAuditFieldwork(tenantCtx(role))}
                    mayRaiseFindings={getPermissionsForRole(role).findings.create && mayDoAuditFieldwork(tenantCtx(role))}
                />
            </TenantProvider>
        </SWRConfig>,
    );
    await flush();
}

/** The link lives in the page's Views menu, which renders its items once opened. */
async function openViewsMenu() {
    const trigger = document.getElementById('audits-views-menu');
    if (trigger) await userEvent.setup().click(trigger);
    await flush();
}
const externalAuditorsLink = () => document.getElementById('audits-external-auditors-link');

it.each(['OWNER', 'ADMIN'] as const)('offers an %s the External auditors pane', async (role) => {
    await renderHub(role);
    await openViewsMenu();
    expect(externalAuditorsLink()).toHaveAttribute('href', '/t/acme/admin/external-auditors');
    expect(externalAuditorsLink()).toHaveTextContent('External auditors');
});

it.each(['EDITOR', 'READER', 'AUDITOR'] as const)('offers an %s no link to it', async (role) => {
    await renderHub(role);
    await openViewsMenu();
    expect(externalAuditorsLink()).toBeNull();
});

it('offers no link to a custom role built on ADMIN that an EDITOR membership carries, which the admin console refuses', async () => {
    await renderHub('ADMIN', [LIST_ROW], 'EDITOR');
    await openViewsMenu();
    expect(externalAuditorsLink()).toBeNull();
});

it('no longer links to the retired auditor list', async () => {
    await renderHub('OWNER');
    await openViewsMenu();
    expect(externalAuditorsLink()).not.toBeNull();
    expect(document.getElementById('audits-auditors-manage-link')).toBeNull();
    expect(document.querySelector('a[href="/t/acme/audits/auditors"]')).toBeNull();
});

it('leads to the client data in an audit firm’s workspace, and in no other', async () => {
    await renderHub('AUDITOR');
    await openViewsMenu();
    expect(document.getElementById('audits-evidence-requests-link')).not.toBeNull();
    expect(document.getElementById('audits-client-data-link')).toBeNull();
    cleanup();
    edition = 'AUDIT';
    await renderHub('AUDITOR');
    await openViewsMenu();
    expect(document.getElementById('audits-client-data-link')).toHaveAttribute('href', '/t/acme/audits/datasets');
});
