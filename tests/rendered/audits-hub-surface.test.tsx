/** @jest-environment jsdom */

/**
 * The Internal Audit hub (`AuditsClient`) — what it offers, and what it says.
 *
 * Every write on this page goes to `POST /audits` or `PUT /audits/{id}`, whose
 * usecase asserts the coarse write tier (`assertCanWrite`) for the audit's own
 * fields, and the audit fieldwork floor for checklist results (#6035). So the
 * audit's controls follow `canWrite`, and the result picker and Finding follow
 * the fieldwork floor: a Reader or an AI admin is shown the audit read-only, and
 * an Auditor records results and raises findings, never a button the server
 * refuses.
 *
 * Each case drives the rendered component and reads what is on screen or what
 * reached the wire — not the source.
 */

import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

type Role = 'EDITOR' | 'READER' | 'AUDITOR';

function tenantCtx(role: Role) {
    const canWrite = role === 'EDITOR';
    return {
        userId: 'user-1',
        tenantId: 'tenant-1',
        tenantSlug: 'acme',
        tenantName: 'Acme',
        role,
        permissions: { canRead: true, canWrite, canAdmin: false, canAudit: false, canExport: true },
        appPermissions: getPermissionsForRole(role),
        modules: { processCanvas: false },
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

async function renderHub(
    role: Role,
    initialAudits: unknown[] = [LIST_ROW],
    over: { hasNis2?: boolean; edition?: 'AUDIT' } = {},
) {
    // A fresh SWR cache per render: the list key is the same in every test,
    // and a cache shared across tests would hand one test the last one's rows.
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider value={{ ...tenantCtx(role), ...(over.edition ? { edition: over.edition } : {}) }}>
                <AuditsClient
                    initialAudits={initialAudits as never}
                    tenantSlug="acme"
                    hasNis2={over.hasNis2 ?? false}
                    canWrite={role === 'EDITOR'}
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

/** Render the list and open the audit's sheet by clicking its table row. */
async function openAudit(role: Role) {
    await renderHub(role);
    await act(async () => {
        fireEvent.click(screen.getAllByText('Q3 internal audit')[0]);
    });
    await flush();
}

/** The audit's sheet — scoped so the list behind it cannot match. */
function pane(): HTMLElement {
    // The Sheet names its dialog twice (a visually hidden title for the
    // accessible name, and the header's visible one); either is inside it.
    const heading = screen.getAllByRole('heading', { level: 2, name: 'Q3 internal audit' })[0];
    return heading.closest('[role="dialog"]') as HTMLElement;
}

/** The page's other surfaces live in its Views menu, rendered once opened. */
async function openViewsMenu() {
    const trigger = document.getElementById('audits-views-menu');
    if (trigger) await userEvent.setup().click(trigger);
    await flush();
}

describe('the Views menu follows the edition', () => {
    it.each([
        [undefined, true],
        ['AUDIT' as const, false],
    ])('NIS2 in use, edition %s: the NIS2, scans and incidents entries shown is %s, and business continuity stays', async (edition, shown) => {
        await renderHub('EDITOR', undefined, { hasNis2: true, edition });
        await openViewsMenu();
        expect(document.getElementById('audits-business-continuity-link')).not.toBeNull();
        for (const id of ['audits-nis2-gap-link', 'audits-scans-link', 'audits-incidents-link']) {
            expect([id, document.getElementById(id) !== null]).toEqual([id, shown]);
        }
    });
});

describe('write controls follow the write tier the server asserts', () => {
    it('a writer is offered create, the status step, the result picker, Edit and Finding', async () => {
        await openAudit('EDITOR');
        expect(document.querySelector('#new-audit-btn')).not.toBeNull();
        const p = within(pane());
        expect(p.getByRole('button', { name: 'In Progress' })).toBeTruthy();
        expect(document.querySelector('#cancel-audit-btn')).not.toBeNull();
        // The pane's only combobox is the checklist row's result picker.
        expect(p.getAllByRole('combobox')).toHaveLength(1);
        expect(document.querySelector('#edit-audit-btn')).not.toBeNull();
        expect(document.querySelector('#new-audit-finding-btn')).not.toBeNull();
    });

    it('a reader is shown the audit read-only: no create, no status step, no result picker', async () => {
        await openAudit('READER');
        expect(document.querySelector('#new-audit-btn')).toBeNull();
        const p = within(pane());
        expect(p.queryByRole('button', { name: 'In Progress' })).toBeNull();
        expect(document.querySelector('#cancel-audit-btn')).toBeNull();
        expect(p.queryAllByRole('combobox')).toHaveLength(0);
        expect(document.querySelector('#edit-audit-btn')).toBeNull();
        expect(document.querySelector('#new-audit-finding-btn')).toBeNull();
        // The result is still stated — by the row's badge.
        expect(p.getByText('Not Tested')).toBeTruthy();
        expect(p.getByText('Verify A.5.1 — policies exist')).toBeTruthy();
    });

    // #6035, owner decision 2026-11-29: the Auditor does fieldwork — it
    // records checklist results and raises findings — and sees the rest of the
    // audit read-only, because it stays on rung 2.
    it('an auditor is offered the result picker and Finding, and nothing else that writes', async () => {
        await openAudit('AUDITOR');
        const p = within(pane());
        expect(p.getAllByRole('combobox')).toHaveLength(1);
        expect(document.querySelector('#new-audit-finding-btn')).not.toBeNull();
        expect(document.querySelector('#new-audit-btn')).toBeNull();
        expect(p.queryByRole('button', { name: 'In Progress' })).toBeNull();
        expect(document.querySelector('#cancel-audit-btn')).toBeNull();
        expect(document.querySelector('#edit-audit-btn')).toBeNull();
    });

    it('an auditor’s result picker sends the result it picked', async () => {
        await openAudit('AUDITOR');
        const trigger = within(pane()).getByRole('combobox');
        await act(async () => { fireEvent.click(trigger); });
        await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Pass' })); });
        await flush();
        const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
        expect(put).toBeTruthy();
        expect(JSON.parse(String(put![1].body))).toEqual({ checklistUpdates: [{ id: 'item-1', result: 'PASS' }] });
    });

    it('the empty state offers a reader no create action, and says who can create', async () => {
        listResponse = { rows: [], truncated: false };
        await renderHub('READER', []);
        expect(screen.getByText('No audits yet')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Audit' })).toBeNull();
        expect(screen.getByText('Owners, Admins and Editors can create audits.')).toBeTruthy();
    });

    it('the empty state still offers a writer the create action', async () => {
        listResponse = { rows: [], truncated: false };
        await renderHub('EDITOR', []);
        expect(screen.getAllByRole('button', { name: 'Audit' }).length).toBeGreaterThan(0);
        expect(screen.queryByText('Owners, Admins and Editors can create audits.')).toBeNull();
    });

    it('`?create=1` (the /audits/new shim) opens the create dialog for a writer only', async () => {
        currentSearch = new URLSearchParams('create=1');
        await renderHub('READER');
        expect(document.querySelector('#new-audit-form')).toBeNull();
    });

    it('`?create=1` still opens the create dialog for a writer', async () => {
        currentSearch = new URLSearchParams('create=1');
        await renderHub('EDITOR');
        expect(document.querySelector('#new-audit-form')).not.toBeNull();
    });
});

/** The sentence `assertCanWrite` refuses with, in the API's error envelope. */
const FORBIDDEN = {
    status: 403,
    body: { error: { code: 'FORBIDDEN', message: 'You do not have permission to modify records in this context.' } },
};

function errorToasts(): string[] {
    return (toast.error as jest.Mock).mock.calls.map(([m]) => String(m));
}

describe('a refused write says why', () => {
    it('a refused status change shows the server\'s reason, not the generic sentence', async () => {
        await openAudit('EDITOR');
        putRefusal = FORBIDDEN;
        await act(async () => {
            fireEvent.click(within(pane()).getByRole('button', { name: 'In Progress' }));
        });
        await flush();
        expect(errorToasts()).toEqual([FORBIDDEN.body.error.message]);
    });

    it('a refused checklist result shows the server\'s reason', async () => {
        await openAudit('EDITOR');
        putRefusal = FORBIDDEN;
        await act(async () => { fireEvent.click(within(pane()).getByRole('combobox')); });
        const option = await screen.findByRole('option', { name: /^pass$/i });
        await act(async () => { fireEvent.click(option); });
        await flush();
        expect(errorToasts()).toEqual([FORBIDDEN.body.error.message]);
    });

    it('a refused edit shows the server\'s reason', async () => {
        await openAudit('EDITOR');
        putRefusal = FORBIDDEN;
        await act(async () => { fireEvent.click(document.querySelector('#edit-audit-btn')!); });
        await flush();
        await act(async () => {
            fireEvent.submit(document.querySelector('#edit-audit-form') as HTMLFormElement);
        });
        await flush();
        expect(errorToasts()).toEqual([FORBIDDEN.body.error.message]);
    });

    it('a refusal with no reason in the body falls back to the caller\'s own sentence', async () => {
        await openAudit('EDITOR');
        putRefusal = { status: 500, body: {} };
        await act(async () => {
            fireEvent.click(within(pane()).getByRole('button', { name: 'In Progress' }));
        });
        await flush();
        expect(errorToasts()).toEqual(['Failed to update audit status.']);
    });
});

describe('the auditors', () => {
    it('the pane shows the audit\'s auditors', async () => {
        await openAudit('READER');
        const list = document.querySelector('#audit-auditors') as HTMLElement;
        expect(list).not.toBeNull();
        expect(within(list).getByText('Auditors')).toBeTruthy();
        expect(within(list).getByText('Jane Auditor, Raj Reviewer')).toBeTruthy();
    });

    it('an audit with no auditors shows no empty Auditors line', async () => {
        detail.auditors = null;
        await openAudit('READER');
        expect(document.querySelector('#audit-auditors')).toBeNull();
    });

    it('the edit dialog opens on the pane\'s auditors and saves a change to them', async () => {
        await openAudit('EDITOR');
        await act(async () => { fireEvent.click(document.querySelector('#edit-audit-btn')!); });
        await flush();
        const input = document.querySelector('#edit-audit-auditors') as HTMLInputElement;
        expect(input.value).toBe('Jane Auditor, Raj Reviewer');

        await act(async () => { fireEvent.change(input, { target: { value: 'Jane Auditor' } }); });
        await act(async () => {
            fireEvent.submit(document.querySelector('#edit-audit-form') as HTMLFormElement);
        });
        await flush();

        const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
        expect(JSON.parse(String(put![1].body)).auditors).toBe('Jane Auditor');
    });
});

describe('labels, not stored codes', () => {
    it('a finding\'s severity reads as its label in the pane', async () => {
        await openAudit('READER');
        const p = within(pane());
        expect(p.getByText('High')).toBeTruthy();
        expect(p.queryByText('HIGH')).toBeNull();
    });

    it('the new-audit form names a cycle\'s framework, not its key', async () => {
        frameworksResponse = [{ key: 'ISO27001', name: 'ISO/IEC 27001' }];
        cyclesResponse = [
            { id: 'cyc-1', name: 'FY26 recert', frameworkKey: 'ISO27001', status: 'PLANNING' },
            // Not in the catalogue — the key is all there is to show.
            { id: 'cyc-2', name: 'Pilot', frameworkKey: 'CUSTOM-X', status: 'PLANNING' },
        ];
        currentSearch = new URLSearchParams('create=1');
        await renderHub('EDITOR');
        await flush();
        await act(async () => { fireEvent.click(document.querySelector('#audit-cycle-select')!); });
        expect(await screen.findByRole('option', { name: 'FY26 recert · ISO/IEC 27001' })).toBeTruthy();
        expect(screen.queryByRole('option', { name: 'FY26 recert · ISO27001' })).toBeNull();
        expect(screen.getByRole('option', { name: 'Pilot · CUSTOM-X' })).toBeTruthy();
    });
});

describe('what the page says', () => {
    const en = jest.requireActual('../../messages/en.json');
    const bg = jest.requireActual('../../messages/bg.json');
    const CYCLE = { id: 'cyc-1', name: 'FY26 recert', frameworkKey: 'ISO27001', status: 'PLANNING' };

    /** The banner appears once the list read lands, so wait for it. */
    async function bannerText(): Promise<string> {
        return (await screen.findByTestId('list-truncation-banner')).textContent ?? '';
    }

    it('past the cap, the banner points at the cycle filter', async () => {
        listResponse = { rows: [LIST_ROW], truncated: true };
        cyclesResponse = [CYCLE];
        await renderHub('READER');
        // The hint waits on the cycle list too — the picker is what it names.
        await waitFor(async () => expect(await bannerText()).toContain(en.audits.hub.truncatedHint));
        expect(await bannerText()).not.toContain(en.common.truncationBanner.refine);
    });

    it('with no cycle to pick, the banner states the cap and offers no hint', async () => {
        listResponse = { rows: [LIST_ROW], truncated: true };
        cyclesResponse = [];
        await renderHub('READER');
        const text = await bannerText();
        expect(text).toContain('Showing the first');
        expect(text).not.toContain(en.common.truncationBanner.refine);
        expect(text).not.toContain(en.audits.hub.truncatedHint);
    });

    it('already scoped to a cycle, the banner does not tell you to pick one', async () => {
        listResponse = { rows: [LIST_ROW], truncated: true };
        cyclesResponse = [CYCLE];
        // The cycle page's "View in the hub" link: `?cycleId=` seeds the facet.
        currentSearch = new URLSearchParams('cycleId=cyc-1');
        window.history.replaceState(null, '', '/t/acme/audits?cycleId=cyc-1');
        await renderHub('READER', [LIST_ROW]);
        // Wait for the cycle list as well, so the absence is not a race.
        await waitFor(() =>
            expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/audits/cycles'))).toBe(true),
        );
        await flush();
        window.history.replaceState(null, '', '/');
        const text = await bannerText();
        expect(text).not.toContain(en.audits.hub.truncatedHint);
        expect(text).not.toContain(en.common.truncationBanner.refine);
    });

    it('the new-audit dialog no longer says the checklist can be edited after creation', async () => {
        // Nothing on the page — and no API — adds, rewords or removes a
        // checklist item; only each item's result can be recorded.
        currentSearch = new URLSearchParams('create=1');
        await renderHub('EDITOR');
        const dialog = screen.getByRole('dialog');
        expect(dialog.textContent).toContain(en.audits.newModal.description);
        expect(en.audits.newModal.description).not.toMatch(/edit it after creation/i);
        expect(bg.audits.newModal.description).not.toMatch(/можете да го редактирате/);
    });
});

// #6033, owner decision 2026-11-29: the Auditor's DSAR view key opens the
// register, and an Auditor has no admin console to reach it from, so the hub
// links it. The link is asked with the page's own row, so it is offered exactly
// where the page opens, and not to an Owner or Admin, who reach it from the
// admin console.
describe('the DSAR register link', () => {
    async function renderAs(role: 'AUDITOR' | 'OWNER' | 'READER', appPermissions = getPermissionsForRole(role)) {
        render(
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <TenantProvider
                    value={{
                        ...tenantCtx('READER'),
                        role,
                        membershipRole: role,
                        permissions: { canRead: true, canWrite: role === 'OWNER', canAdmin: role === 'OWNER', canAudit: role !== 'READER', canExport: true },
                        appPermissions,
                    } as never}
                >
                    <AuditsClient
                        initialAudits={[LIST_ROW] as never}
                        tenantSlug="acme"
                        hasNis2={false}
                        canWrite={role === 'OWNER'}
                    />
                </TenantProvider>
            </SWRConfig>,
        );
        await flush();
    }

    // #6034 — the workpapers page, on its route's gate: audits.manage or
    // audits.workpaper_view (OWNER, ADMIN, AUDITOR).
    it.each(['AUDITOR', 'OWNER'] as const)('the Workpapers link is offered to an %s', async (role) => {
        await renderAs(role);
        await openViewsMenu();
        expect(document.getElementById('audits-workpapers-link')?.getAttribute('href')).toBe('/t/acme/audits/workpapers');
    });

    it('the Workpapers link is not offered to a Reader', async () => {
        await renderAs('READER');
        await openViewsMenu();
        expect(document.getElementById('audits-cycles-link')).not.toBeNull();
        expect(document.getElementById('audits-workpapers-link')).toBeNull();
    });

    it('is offered to an Auditor, and opens the register', async () => {
        await renderAs('AUDITOR');
        await openViewsMenu();
        expect(document.getElementById('audits-cycles-link')).not.toBeNull();
        const link = document.getElementById('audits-dsar-register-link');
        expect(link?.getAttribute('href')).toBe('/t/acme/admin/dsar-requests');
        expect(link?.textContent).toBe('Data subject requests');
    });

    it('is not offered to an Owner, who has the admin console', async () => {
        await renderAs('OWNER');
        await openViewsMenu();
        expect(document.getElementById('audits-cycles-link')).not.toBeNull();
        expect(document.getElementById('audits-dsar-register-link')).toBeNull();
    });

    it('is not offered to a Reader', async () => {
        await renderAs('READER');
        await openViewsMenu();
        expect(document.getElementById('audits-cycles-link')).not.toBeNull();
        expect(document.getElementById('audits-dsar-register-link')).toBeNull();
    });

    it('is not offered to an Auditor membership whose custom role withholds the view key', async () => {
        const withheld = getPermissionsForRole('AUDITOR');
        await renderAs('AUDITOR', { ...withheld, admin: { ...withheld.admin, compliance_dsar_view: false } });
        await openViewsMenu();
        expect(document.getElementById('audits-cycles-link')).not.toBeNull();
        expect(document.getElementById('audits-dsar-register-link')).toBeNull();
    });
});
