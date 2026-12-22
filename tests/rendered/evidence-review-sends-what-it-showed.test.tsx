/**
 * The evidence page sends back the content it showed.
 *
 * Every place that decides on evidence (the list row, its rejection dialog, the
 * details panel and the bulk action) sends the `reviewMarker` that came with
 * what is on screen, so the server can refuse a decision on content that has
 * changed since. A refusal shows the server's sentence and reads the list
 * again, and a bulk approval says how many rows had changed.
 *
 * Mounts the REAL `EvidenceClient` (fetch faked by path; see
 * `./evidence-client-harness`).
 */
import * as React from 'react';
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';

jest.setTimeout(180_000);
configure({ asyncUtilTimeout: 20_000 });

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p.startsWith('/') ? p : `/${p}`}`,
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({
        tenantSlug: 'acme',
        tenantName: 'Acme',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
    }),
    usePermissions: () => ({}),
    useCurrentUserId: () => 'user-me',
    useMoneyFormatter: () => (v: number | null | undefined) => (v == null ? '' : String(v)),
    useModules: () => ({}),
}));

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const walk = (root: unknown, path: string) =>
        path.split('.').reduce(
            (o: unknown, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, unknown>();
    const make = (ns: string) => {
        if (cache.has(ns)) return cache.get(ns);
        const t = (key: string, values?: Record<string, unknown>) => {
            const v = walk(walk(en, ns), key);
            if (typeof v !== 'string') return key;
            const plural = v.replace(
                /\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g,
                (_m, name, one, other) => {
                    const n = Number(values?.[name]);
                    return (n === 1 ? one : other).replace('#', String(n));
                },
            );
            return plural.replace(/\{(\w+)\}/g, (m, name) => (values && name in values ? String(values[name]) : m));
        };
        t.rich = (key: string) => walk(walk(en, ns), key) ?? key;
        t.has = (key: string) => typeof walk(walk(en, ns), key) === 'string';
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockSearchParams = new URLSearchParams();
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return {
        useRouter: () => router,
        usePathname: () => '/t/acme/evidence',
        useSearchParams: () => mockSearchParams,
        useParams: () => ({ tenantSlug: 'acme' }),
    };
});

jest.mock('@/components/layout/PageBreadcrumbs', () => ({ PageBreadcrumbs: () => null }));
jest.mock('@/components/LinkedTasksPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/ui/user-combobox', () => ({ UserCombobox: () => null }));
const toastInfo = jest.fn();
const toastError = jest.fn();
jest.mock('sonner', () => {
    const actual = jest.requireActual('sonner');
    return {
        ...actual,
        toast: Object.assign((...a: unknown[]) => actual.toast(...a), {
            ...actual.toast,
            error: (...a: unknown[]) => toastError(...a),
            info: (...a: unknown[]) => toastInfo(...a),
        }),
    };
});

import {
    enText,
    evidenceRow,
    installEvidenceFetch,
    makeServer,
    mountEvidenceClient,
} from './evidence-client-harness';

const SHOWN = 'a'.repeat(64);
const SHEET_SHOWN = 'b'.repeat(64);
const ROW = evidenceRow({ status: 'SUBMITTED', reviewMarker: SHOWN });

const reviewBodies = (server: ReturnType<typeof makeServer>, path: string) =>
    server.calls.filter((c) => c.method === 'POST' && c.path === path).map((c) => c.body);

async function click(el: HTMLElement) {
    await act(async () => {
        fireEvent.click(el);
    });
}

async function confirmRejection(reason: string) {
    const dialog = await screen.findByRole('dialog', { name: enText('evidence.reject.title') });
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: reason } });
    await click(within(dialog).getByRole('button', { name: enText('evidence.reject.confirm') }));
}

beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/t/acme/evidence');
    for (const k of Array.from(mockSearchParams.keys())) mockSearchParams.delete(k);
    toastError.mockClear();
    toastInfo.mockClear();
});

describe('a decision sends the content that was on screen', () => {
    it('from the list row, and shows the new content when it is refused', async () => {
        const message = 'This evidence changed after you opened it. Read it again before you decide.';
        const server = makeServer({
            rows: [ROW],
            mutate: () => ({ status: 409, body: { error: { code: 'CONFLICT', message } } }),
        });
        installEvidenceFetch(server);
        mountEvidenceClient(server, { role: 'ADMIN' });
        const [approve] = await screen.findAllByLabelText(enText('evidence.approveEvidence'));
        server.rows = [{ ...ROW, title: 'Retitled export', reviewMarker: 'c'.repeat(64) }];
        await click(approve);

        await waitFor(() => expect(toastError.mock.calls.map((c) => c[0])).toContain(message));
        expect(reviewBodies(server, `/evidence/${ROW.id}/review`)).toEqual([
            { action: 'APPROVED', comment: '', reviewMarker: SHOWN },
        ]);
        expect((await screen.findAllByText('Retitled export')).length).toBeGreaterThan(0);
    });

    it('from the rejection dialog a list row opens', async () => {
        const server = makeServer({ rows: [ROW] });
        installEvidenceFetch(server);
        mountEvidenceClient(server, { role: 'ADMIN' });
        const [reject] = await screen.findAllByLabelText(enText('evidence.rejectEvidence'));
        await click(reject);
        await confirmRejection('Out of date');
        await waitFor(() =>
            expect(reviewBodies(server, `/evidence/${ROW.id}/review`)).toEqual([
                { action: 'REJECTED', comment: 'Out of date', reviewMarker: SHOWN },
            ]),
        );
    });

    it('from the details panel, which names the record it read itself', async () => {
        const server = makeServer({
            rows: [ROW],
            detail: () => ({ ...ROW, reviewMarker: SHEET_SHOWN, fileSize: 10, reviews: [], tags: [] }),
        });
        installEvidenceFetch(server);
        mockSearchParams.set('ev', ROW.id);
        mountEvidenceClient(server, { role: 'ADMIN' });
        const approve = await waitFor(() => {
            const el = document.getElementById('evidence-sheet-approve-btn');
            if (!el) throw new Error('approve is not offered');
            return el;
        });
        await click(approve);
        await waitFor(() =>
            expect(reviewBodies(server, `/evidence/${ROW.id}/review`)).toEqual([
                { action: 'APPROVED', comment: '', reviewMarker: SHEET_SHOWN },
            ]),
        );
    });

    it('from the bulk action, and says how many rows had changed', async () => {
        const server = makeServer({
            rows: [ROW],
            mutate: () => ({
                status: 200,
                body: { approved: 0, skipped: 1, skippedNotSubmitted: 0, skippedSelfReview: 0, skippedChanged: 1 },
            }),
        });
        installEvidenceFetch(server);
        mountEvidenceClient(server, { role: 'ADMIN' });
        await screen.findAllByText(ROW.title);
        await click(screen.getAllByRole('checkbox')[0]);
        fireEvent.click(document.getElementById('bulk-action-select')!);
        fireEvent.click(within(await screen.findByRole('listbox')).getByText(enText('evidence.list.bulkApprove')));
        await click(await screen.findByRole('button', { name: /apply/i }));
        await click(await screen.findByRole('button', { name: enText('evidence.list.bulkApproveConfirm') }));

        await waitFor(() =>
            expect(reviewBodies(server, '/evidence/bulk/approve')).toEqual([
                { evidenceIds: [ROW.id], reviewMarkers: { [ROW.id]: SHOWN } },
            ]),
        );
        await waitFor(() => expect(toastInfo).toHaveBeenCalled());
        expect(String(toastInfo.mock.calls[0][0])).toContain('skipped 1 (changed after you opened the list)');
    });
});
