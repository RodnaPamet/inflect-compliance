/**
 * Infleqt Audit 4Up (#6459) — the find and replace dialog on an audit's pane
 * (owner decisions 164-167).
 *
 *   - nothing is previewed until there is something to find;
 *   - the preview lists each request with what it becomes, and a request left
 *     as it is shows why and cannot be ticked;
 *   - the apply sends the ticked requests with the fingerprints their preview
 *     gave, and the same text and options;
 *   - changing the text after a preview asks for a new one before applying;
 *   - the result says what changed and what was left as it is.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { chosenReplacements, FindReplaceModal, type ReplacePreviewPayload } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/FindReplaceModal';
import en from '../../messages/en.json';

const m = en.audits.evidenceRequests.findReplace;
const FP = (c: string) => c.repeat(64);

const PREVIEW: ReplacePreviewPayload = {
    changeable: 2,
    occurrences: 3,
    matches: [
        {
            id: 'r-1',
            label: 'ER-1',
            status: 'OPEN',
            title: 'Bank statements FY2025',
            titleAfter: 'Bank statements FY2026',
            titleMatches: 1,
            descriptionMatches: 1,
            descriptionExcerpt: { before: 'accounts for FY2025', after: 'accounts for FY2026' },
            fingerprint: FP('a'),
            skip: null,
        },
        {
            id: 'r-2',
            label: 'ER-2',
            status: 'DRAFT',
            title: 'Payroll',
            titleAfter: null,
            titleMatches: 0,
            descriptionMatches: 1,
            descriptionExcerpt: { before: 'register for FY2025', after: 'register for FY2026' },
            fingerprint: FP('b'),
            skip: null,
        },
        {
            id: 'r-3',
            label: 'ER-3',
            status: 'ACCEPTED',
            title: 'Leases FY2025',
            titleAfter: 'Leases FY2026',
            titleMatches: 1,
            descriptionMatches: 0,
            descriptionExcerpt: null,
            fingerprint: FP('c'),
            skip: 'WRONG_STATUS',
        },
    ],
};

function respond(body: unknown) {
    return { ok: true, json: async () => body };
}

function open(onReplaced = jest.fn()) {
    render(<FindReplaceModal open setOpen={jest.fn()} auditId="a-1" onReplaced={onReplaced} />);
    return onReplaced;
}

async function previewWith(fetchMock: jest.Mock) {
    fireEvent.change(document.getElementById('find-replace-find')!, { target: { value: 'FY2025' } });
    fireEvent.change(document.getElementById('find-replace-replacement')!, { target: { value: 'FY2026' } });
    fetchMock.mockResolvedValueOnce(respond(PREVIEW));
    await act(async () => {
        fireEvent.click(document.getElementById('find-replace-preview')!);
    });
}

afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
});

describe('FindReplaceModal', () => {
    it('previews nothing until there is something to find', () => {
        open();
        expect(document.getElementById('find-replace-preview')).toBeDisabled();
    });

    it('lists what each request becomes, and why one is left as it is', async () => {
        const fetchMock = jest.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
        open();
        await previewWith(fetchMock);
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/audits/evidence-requests/find-replace/preview', expect.objectContaining({ method: 'POST' }));
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
            auditId: 'a-1',
            find: 'FY2025',
            replacement: 'FY2026',
            matchCase: false,
            fields: ['title', 'description'],
        });
        expect(screen.getByText(m.titleBecomes.replace('{title}', 'Bank statements FY2026'))).toBeInTheDocument();
        expect(screen.getByText('register for FY2026')).toBeInTheDocument();
        expect(document.getElementById('find-replace-skip-r-3')).toHaveTextContent(m.skip.WRONG_STATUS);
        expect(document.getElementById('find-replace-pick-r-3')).toBeDisabled();
        // On a phone the status goes under the text rather than taking a column from it (4UH).
        const row = document.getElementById('find-replace-pick-r-3')!.closest('label')!;
        expect(row.lastElementChild).toHaveTextContent(en.audits.evidenceRequests.status.ACCEPTED);
        expect(row.lastElementChild).toHaveClass('max-md:basis-full');
    });

    it('applies the ticked requests with their preview fingerprints, and reports the result', async () => {
        const fetchMock = jest.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
        const onReplaced = open();
        await previewWith(fetchMock);
        fireEvent.click(document.getElementById('find-replace-pick-r-2')!);
        fetchMock.mockResolvedValueOnce(respond({ changed: 1, changedIds: ['r-1'], skipped: [] }));
        await act(async () => {
            fireEvent.click(document.getElementById('find-replace-apply')!);
        });
        const [url, init] = fetchMock.mock.calls[1];
        expect(url).toBe('/api/t/acme/audits/evidence-requests/find-replace');
        expect(JSON.parse(init.body)).toEqual({
            auditId: 'a-1',
            find: 'FY2025',
            replacement: 'FY2026',
            matchCase: false,
            fields: ['title', 'description'],
            requests: [{ id: 'r-1', fingerprint: FP('a') }],
        });
        expect(document.getElementById('find-replace-changed')).toHaveTextContent(m.changed.replace('{count}', '1'));
        expect(onReplaced).toHaveBeenCalled();
    });

    it('asks for a new preview when the text changes after one', async () => {
        const fetchMock = jest.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
        open();
        await previewWith(fetchMock);
        expect(document.getElementById('find-replace-apply')).toBeInTheDocument();
        fireEvent.change(document.getElementById('find-replace-replacement')!, { target: { value: 'FY2027' } });
        expect(document.getElementById('find-replace-apply')).toBeNull();
        expect(document.getElementById('find-replace-preview')).toBeEnabled();
        expect(document.getElementById('find-replace-list')).toBeNull();
    });

    it('lists what was left as it is, with the reason', async () => {
        const fetchMock = jest.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
        open();
        await previewWith(fetchMock);
        fetchMock.mockResolvedValueOnce(
            respond({ changed: 1, changedIds: ['r-2'], skipped: [{ id: 'r-1', label: 'ER-1', title: 'Bank statements FY2025', reason: 'CHANGED' }] }),
        );
        await act(async () => {
            fireEvent.click(document.getElementById('find-replace-apply')!);
        });
        expect(document.getElementById('find-replace-skipped')).toHaveTextContent(m.skip.CHANGED);
    });
});

describe('chosenReplacements', () => {
    it('sends the changeable requests not unticked, with their fingerprints', () => {
        const base = { label: '', status: 'OPEN' as const, title: '', titleAfter: null, titleMatches: 1, descriptionMatches: 0, descriptionExcerpt: null };
        const matches = [
            { ...base, id: 'a', fingerprint: 'fa', skip: null },
            { ...base, id: 'b', fingerprint: 'fb', skip: null },
            { ...base, id: 'c', fingerprint: 'fc', skip: 'WRONG_STATUS' as const },
        ];
        expect(chosenReplacements(matches, new Set(['b']))).toEqual([{ id: 'a', fingerprint: 'fa' }]);
    });
});
