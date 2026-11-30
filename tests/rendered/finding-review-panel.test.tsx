/** @jest-environment jsdom */

/**
 * #6036 — the audit team's review inside a finding's panel.
 *
 *   • off the track, it renders nothing;
 *   • it shows the state in words, who prepared and who reviewed, and the
 *     reviewer's notes;
 *   • it offers exactly the server's steps: prepare to anyone with fieldwork on
 *     a Draft, approve and return to another auditor on a Prepared, never to
 *     the preparer or the assignee, and nothing on a Reviewed finding;
 *   • Edit text only to the person who raised a Draft finding;
 *   • a step reaches the wire as the server expects it, and Return needs notes.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = walk(walk(en, ns), key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/findings',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme' }),
}));

const toast = { success: jest.fn(), error: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
}));

import {
    FindingReviewPanel,
    type FindingReviewFacts,
    type FindingReviewViewer,
} from '@/app/t/[tenantSlug]/(app)/findings/FindingReviewPanel';

const EN = jest.requireActual('../../messages/en.json') as { findings: { review: Record<string, unknown> } };
const r = (key: string) => {
    const v = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], EN.findings.review);
    if (typeof v !== 'string') throw new Error(`no findings.review.${key}`);
    return v;
};

const A = 'auditor-a';
const B = 'auditor-b';

function facts(over: Partial<FindingReviewFacts> = {}): FindingReviewFacts {
    return {
        id: 'f-1',
        title: 'Leavers keep access',
        description: 'Two leavers kept VPN access.',
        type: 'NONCONFORMITY',
        severity: 'HIGH',
        reviewState: 'DRAFT',
        raisedByUserId: A,
        preparedByUserId: null,
        preparedAt: null,
        reviewedByUserId: null,
        reviewedAt: null,
        reviewNotes: null,
        assigneeUserId: null,
        reviewPeople: { raisedBy: { id: A, name: 'Ana Auditor', email: null }, preparedBy: null, reviewedBy: null },
        ...over,
    };
}

const auditor = (userId: string): FindingReviewViewer => ({
    userId,
    mayDoFieldwork: true,
    holdsFieldworkKey: true,
    editsFindings: false,
});

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
    toast.success.mockReset();
    toast.error.mockReset();
});
afterEach(cleanup);

const renderPanel = (finding: FindingReviewFacts, viewer: FindingReviewViewer, onChanged = jest.fn()) =>
    render(<FindingReviewPanel finding={finding} viewer={viewer} tenantSlug="acme" onChanged={onChanged} />);

const buttonIds = () =>
    ['finding-review-edit-text', 'finding-review-prepare', 'finding-review-approve', 'finding-review-return'].filter(
        (id) => document.getElementById(id) !== null,
    );

describe('what it shows', () => {
    it('renders nothing for a finding off the track', () => {
        const { container } = renderPanel(facts({ reviewState: null }), auditor(A));
        expect(container).toBeEmptyDOMElement();
    });

    it('names the state, the people and the notes', () => {
        renderPanel(
            facts({
                reviewState: 'DRAFT',
                reviewNotes: 'Name the two accounts.',
                reviewPeople: { raisedBy: { id: A, name: 'Ana Auditor', email: null }, preparedBy: null, reviewedBy: null },
            }),
            auditor(A),
        );
        expect(document.getElementById('finding-review-state')).toHaveTextContent(r('state.DRAFT'));
        expect(screen.getByText('Ana Auditor')).toBeInTheDocument();
        expect(document.getElementById('finding-review-notes')).toHaveTextContent('Name the two accounts.');
    });
});

describe('what it offers', () => {
    it('a Draft: prepare, and Edit text to its raiser only', () => {
        renderPanel(facts(), auditor(A));
        expect(buttonIds()).toEqual(['finding-review-edit-text', 'finding-review-prepare']);
        cleanup();
        renderPanel(facts(), auditor(B));
        expect(buttonIds()).toEqual(['finding-review-prepare']);
    });

    it('a Prepared finding: approve and return to another auditor; nothing to its preparer or its assignee', () => {
        const prepared = facts({ reviewState: 'PREPARED', preparedByUserId: A, assigneeUserId: 'client-c' });
        renderPanel(prepared, auditor(B));
        expect(buttonIds()).toEqual(['finding-review-approve', 'finding-review-return']);
        cleanup();
        renderPanel(prepared, auditor(A));
        expect(buttonIds()).toEqual([]);
        cleanup();
        renderPanel(prepared, auditor('client-c'));
        expect(buttonIds()).toEqual([]);
    });

    it('a Reviewed finding, or a viewer without fieldwork: nothing', () => {
        renderPanel(facts({ reviewState: 'REVIEWED', preparedByUserId: A }), auditor(B));
        expect(buttonIds()).toEqual([]);
        cleanup();
        renderPanel(facts(), { userId: 'reader', mayDoFieldwork: false, holdsFieldworkKey: false, editsFindings: false });
        expect(buttonIds()).toEqual([]);
    });
});

describe('what it sends', () => {
    it('prepare POSTs to the prepare route and refreshes', async () => {
        const onChanged = jest.fn();
        renderPanel(facts(), auditor(A), onChanged);
        await act(async () => {
            fireEvent.click(document.getElementById('finding-review-prepare')!);
        });
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/findings/f-1/prepare', expect.objectContaining({ method: 'POST' }));
        await waitFor(() => expect(onChanged).toHaveBeenCalled());
    });

    it('return needs notes, and sends them with the decision', async () => {
        renderPanel(facts({ reviewState: 'PREPARED', preparedByUserId: A }), auditor(B));
        await act(async () => {
            fireEvent.click(document.getElementById('finding-review-return')!);
        });
        await waitFor(() => expect(document.getElementById('finding-review-return-submit')).not.toBeNull());
        expect(document.getElementById('finding-review-return-submit')).toBeDisabled();
        fireEvent.change(document.getElementById('finding-review-return-notes')!, { target: { value: 'Name the accounts.' } });
        await act(async () => {
            fireEvent.click(document.getElementById('finding-review-return-submit')!);
        });
        await waitFor(() =>
            expect(fetchMock).toHaveBeenCalledWith(
                '/api/t/acme/findings/f-1/review',
                expect.objectContaining({ body: JSON.stringify({ decision: 'RETURN', notes: 'Name the accounts.' }) }),
            ),
        );
    });
});
