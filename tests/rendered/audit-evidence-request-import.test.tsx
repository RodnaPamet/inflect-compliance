/**
 * #6039 (10b) — importing evidence requests from a CSV.
 *
 *   • the file is read by its fixed column names, people split on `;`, a row
 *     with no title counted and left out, a misspelt column reported, a file
 *     with no title column refused before anything is sent;
 *   • the page's row cap is the API's own;
 *   • a completed or cancelled audit is not offered, and nothing imports until
 *     an open audit is chosen;
 *   • Import as drafts sends DRAFT; Import and request asks about email and
 *     sends OPEN with the answer;
 *   • the result names each skipped and refused row, the refusal in words;
 *   • more rows than one import takes is said, and not offered.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    // A minimal ICU reader: `=0`, `one` and `other` plural branches, then `{name}`.
    const plural = /\{(\w+), plural, ((?:(?:=\d+|one|other) \{[^}]*\} ?)+)\}/g;
    const format = (v: string, params: Record<string, unknown>) => {
        let out = v.replace(plural, (_m, p: string, branches: string) => {
            const n = Number(params[p]);
            const pick: Record<string, string> = {};
            for (const b of branches.matchAll(/(=\d+|one|other) \{([^}]*)\}/g)) pick[b[1]] = b[2];
            const text = pick[`=${n}`] ?? (n === 1 ? pick.one : undefined) ?? pick.other ?? '';
            return text.replace(/#/g, String(n));
        });
        for (const [p, val] of Object.entries(params)) {
            if (typeof val === 'function') continue;
            out = out.replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
        }
        return out;
    };
    const make = (ns: string) => {
        const t = (key: string, params?: Record<string, unknown>) => {
            const v = walk(walk(en, ns), key);
            return typeof v === 'string' ? format(v, params ?? {}) : key;
        };
        Object.assign(t, {
            has: (key: string) => typeof walk(walk(en, ns), key) === 'string',
            rich: (key: string, params?: Record<string, unknown>) =>
                t(key, params).replace(/<\/?code>/g, ''),
        });
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

/** Asks the router to forget the pages it keeps: the list gone to is read again. */
const refresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh, prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/import',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
}));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
jest.mock('@/components/nav/BackAffordance', () => ({ BackAffordance: () => null }));

import {
    IMPORT_COLUMNS,
    IMPORT_MAX_ROWS,
    importTemplateCsv,
    parseRequestCsv,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/import/import-csv';
import { ImportRequestsClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/import/ImportRequestsClient';
import { ImportEvidenceRequestsSchema } from '@/lib/schemas';

const AUDITS = {
    rows: [
        { id: 'a-open', title: 'Q4 access audit', status: 'IN_PROGRESS' },
        { id: 'a-done', title: 'Q3 access audit', status: 'COMPLETED' },
    ],
    truncated: false,
};

const fetchMock = jest.fn();
beforeEach(() => {
    swr.mockReset();
    swr.mockReturnValue({ data: AUDITS, isLoading: false, error: undefined, mutate: jest.fn() });
    fetchMock.mockReset();
    (globalThis as { fetch: unknown }).fetch = fetchMock;
});
afterEach(cleanup);

const CSV = [
    'title,description,due_date,control_code,requester_emails,requestee_emails',
    'Access review,Last quarter,2026-12-31,A.5.18,,client@example.com; second@example.com',
    'Backup logs,,,,colleague@example.com,client@example.com',
].join('\n');

async function chooseFile(text: string) {
    const input = document.getElementById('evidence-request-import-file') as HTMLInputElement;
    const file = new File([text], 'requests.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [file] } });
    // The file is read asynchronously; wait for the page to show what it read.
    await waitFor(() =>
        expect(
            document.getElementById('evidence-request-import-count') ??
                screen.queryByTestId('evidence-request-import-no-title-column'),
        ).not.toBeNull(),
    );
}

function okResponse(body: unknown) {
    return { ok: true, status: 200, json: async () => body } as Response;
}

describe('reading the file', () => {
    it('reads the fixed columns and splits people on ;', () => {
        const parsed = parseRequestCsv(CSV);
        expect(parsed.rows).toEqual([
            {
                title: 'Access review',
                description: 'Last quarter',
                dueDate: '2026-12-31',
                controlCode: 'A.5.18',
                requesterEmails: [],
                requesteeEmails: ['client@example.com', 'second@example.com'],
            },
            {
                title: 'Backup logs',
                requesterEmails: ['colleague@example.com'],
                requesteeEmails: ['client@example.com'],
            },
        ]);
        expect(parsed).toMatchObject({ untitled: 0, unknownColumns: [], missingTitleColumn: false });
    });

    it('counts a row with no title, reports a misspelt column, and survives a byte-order mark', () => {
        const parsed = parseRequestCsv('﻿title,requestee_email\nOne,a@x.com\n,b@x.com\n');
        expect(parsed.rows.map((r) => r.title)).toEqual(['One']);
        expect(parsed.untitled).toBe(1);
        expect(parsed.unknownColumns).toEqual(['requestee_email']);
        expect(parsed.rows[0].requesteeEmails).toEqual([]);
    });

    it('marks a file with no title column', () => {
        expect(parseRequestCsv('name,due_date\nOne,2026-01-01\n').missingTitleColumn).toBe(true);
    });

    it('writes a template the importer reads back as one row', () => {
        const parsed = parseRequestCsv(importTemplateCsv());
        expect(parsed.rows).toHaveLength(1);
        expect(parsed.unknownColumns).toEqual([]);
        expect(importTemplateCsv().split('\n')[0]).toBe(IMPORT_COLUMNS.join(','));
    });

    it('caps rows where the API does', () => {
        const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `R${i}` }));
        const body = (n: number) => ({ auditId: 'a', mode: 'DRAFT', rows: rows(n) });
        expect(ImportEvidenceRequestsSchema.safeParse(body(IMPORT_MAX_ROWS)).success).toBe(true);
        expect(ImportEvidenceRequestsSchema.safeParse(body(IMPORT_MAX_ROWS + 1)).success).toBe(false);
    });
});

describe('the import page', () => {
    it('imports nothing until an open audit is chosen', async () => {
        render(<ImportRequestsClient tenantSlug="acme" initialAuditId="a-done" />);
        await chooseFile(CSV);
        expect(screen.getByText('2 requests to import')).toBeTruthy();
        expect((document.getElementById('evidence-request-import-drafts') as HTMLButtonElement).disabled).toBe(true);
        expect((document.getElementById('evidence-request-import-request') as HTMLButtonElement).disabled).toBe(true);
        expect(document.getElementById('evidence-request-import-needs-audit')).not.toBeNull();
    });

    it('imports as drafts and reports skipped and refused rows in words', async () => {
        fetchMock.mockResolvedValue(
            okResponse({
                created: 1,
                createdIds: ['r-9'],
                skipped: [{ row: 2, title: 'Backup logs', reason: 'DUPLICATE_TITLE' }],
                errors: [{ row: 3, title: 'Firewall rules', reason: 'UNKNOWN_PERSON' }],
            }),
        );
        render(<ImportRequestsClient tenantSlug="acme" initialAuditId="a-open" />);
        await chooseFile(CSV);
        fireEvent.click(document.getElementById('evidence-request-import-drafts')!);

        await waitFor(() => expect(document.getElementById('evidence-request-import-created')).not.toBeNull());
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/audits/evidence-requests/import');
        const sent = JSON.parse(init.body as string);
        expect(sent).toMatchObject({ auditId: 'a-open', mode: 'DRAFT', notifyByEmail: false });
        expect(sent.rows[0]).toEqual({
            title: 'Access review',
            description: 'Last quarter',
            dueDate: '2026-12-31',
            controlCode: 'A.5.18',
            requesterEmails: [],
            requesteeEmails: ['client@example.com', 'second@example.com'],
        });
        expect(screen.getByText('1 draft created')).toBeTruthy();
        expect(refresh).toHaveBeenCalled();
        expect(screen.getByText('Row 2: Backup logs')).toBeTruthy();
        expect(
            screen.getByText('Row 3: Firewall rules — an email is not an active member of this workspace'),
        ).toBeTruthy();
    });

    it('asks about email before importing and requesting, and sends the answer', async () => {
        fetchMock.mockResolvedValue(okResponse({ created: 2, createdIds: ['r-1', 'r-2'], skipped: [], errors: [] }));
        render(<ImportRequestsClient tenantSlug="acme" initialAuditId="a-open" />);
        await chooseFile(CSV);
        fireEvent.click(document.getElementById('evidence-request-import-request')!);
        expect(fetchMock).not.toHaveBeenCalled();

        fireEvent.click(await screen.findByText('Skip email'));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({
            mode: 'OPEN',
            notifyByEmail: false,
        });
        expect(await screen.findByText('2 requests sent')).toBeTruthy();
    });

    it('says a file is over the cap and does not offer it', async () => {
        const big = ['title', ...Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => `Request ${i}`)].join('\n');
        render(<ImportRequestsClient tenantSlug="acme" initialAuditId="a-open" />);
        await chooseFile(big);
        expect(screen.getByTestId('evidence-request-import-over-cap')).toBeTruthy();
        expect((document.getElementById('evidence-request-import-drafts') as HTMLButtonElement).disabled).toBe(true);
    });

    it('refuses a file with no title column before sending anything', async () => {
        render(<ImportRequestsClient tenantSlug="acme" initialAuditId="a-open" />);
        await chooseFile('name\nOne\n');
        expect(screen.getByTestId('evidence-request-import-no-title-column')).toBeTruthy();
        expect(document.getElementById('evidence-request-import-drafts')).toBeNull();
    });
});
