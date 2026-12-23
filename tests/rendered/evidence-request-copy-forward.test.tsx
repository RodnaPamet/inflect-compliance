/**
 * Infleqt Audit 1d — copying a prior audit's evidence requests forward, on
 * the audit's requests panel.
 *
 *   • the panel offers "Copy from a prior audit" only in the audit edition, to
 *     someone doing fieldwork, on an audit still open;
 *   • the modal starts on the newest other audit, ticks every request but a
 *     cancelled one, and sends exactly the ticked ids;
 *   • the result says what was created, skipped and copied with changes;
 *   • with no other audit it says so and offers nothing to copy.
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
            if (params) {
                // A minimal ICU plural: `=0`, `one` for 1, `other` otherwise.
                v = (v as string).replace(
                    /\{(\w+), plural, (?:=0 \{([^}]*)\} )?one \{([^}]*)\} other \{([^}]*)\}\}/g,
                    (_m, p, zero, one, other) => {
                        const n = Number(params[p]);
                        const form = n === 0 && zero !== undefined ? zero : n === 1 ? one : other;
                        return form.replace(/#/g, String(n));
                    },
                );
                for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            }
            return v as string;
        };
        Object.assign(t, { has: (key: string) => typeof walk(walk(en, ns), key) === 'string' });
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
let edition: string | undefined = 'AUDIT';
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    useStoredEdition: () => edition,
}));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: (props: { id: string }) => <div data-testid={props.id} />,
}));

import { AuditRequestsPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/AuditRequestsPanel';
import {
    CopyForwardModal,
    priorAuditChoices,
    type CopyForwardResult,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/CopyForwardModal';

const audits = [
    { id: 'a-1', title: 'FY2026', createdAt: '2026-07-01T00:00:00.000Z' },
    { id: 'a-0', title: 'FY2024', createdAt: '2024-07-01T00:00:00.000Z' },
    { id: 'a-9', title: 'FY2025', createdAt: '2025-07-01T00:00:00.000Z' },
];

function request(id: string, number: number, title: string, status: string) {
    return { id, auditId: 'a-9', number, label: `R-${number}`, title, status, requesters: [], requestees: [] };
}

const priorRequests = {
    requests: [request('r-1', 1, 'Stock count sheets', 'ACCEPTED'), request('r-2', 2, 'Bank confirmations', 'CANCELLED')],
    truncated: false,
};

function answer(byKey: Record<string, unknown>) {
    swr.mockImplementation((key: string | null) => ({
        data: key ? byKey[key] : undefined,
        isLoading: false,
        mutate: jest.fn(),
    }));
}

let fetchMock: jest.Mock;
beforeEach(() => {
    jest.clearAllMocks();
    edition = 'AUDIT';
    fetchMock = jest.fn();
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
});
afterEach(cleanup);

describe('the panel button', () => {
    beforeEach(() => answer({ '/audits/evidence-requests?auditId=a-1': { requests: [], truncated: false } }));
    const button = () => document.getElementById('copy-forward-evidence-requests-btn');

    it('is offered in Infleqt Audit to someone doing fieldwork on an open audit', () => {
        render(<AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly={false} mayDoFieldwork />);
        expect(button()?.textContent).toBe('Copy from a prior audit');
    });

    it('is not offered in Inflect Compliance, off the fieldwork floor or on a completed audit', () => {
        edition = undefined;
        const first = render(<AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly={false} mayDoFieldwork />);
        expect(button()).toBeNull();
        first.unmount();
        edition = 'AUDIT';
        const second = render(
            <AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly={false} mayDoFieldwork={false} />,
        );
        expect(button()).toBeNull();
        second.unmount();
        render(<AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly mayDoFieldwork />);
        expect(button()).toBeNull();
    });
});

describe('the copy-forward modal', () => {
    it('lists the other audits newest first', () => {
        expect(priorAuditChoices(audits, 'a-1').map((a) => a.id)).toEqual(['a-9', 'a-0']);
    });

    it('starts on last year, leaves a cancelled request unticked, sends the ticked ids and shows the result', async () => {
        answer({ '/audits': { rows: audits, truncated: false }, '/audits/evidence-requests?auditId=a-9': priorRequests });
        const result: CopyForwardResult = {
            created: 1,
            createdIds: ['n-1'],
            skipped: [],
            adjusted: [
                {
                    label: 'R-1',
                    title: 'Stock count sheets',
                    peopleDropped: [{ id: 'u-9', name: 'Lea' }],
                    controlDropped: false,
                },
            ],
        };
        fetchMock.mockResolvedValue({ ok: true, json: async () => result });
        const onCopied = jest.fn();
        render(<CopyForwardModal open setOpen={jest.fn()} auditId="a-1" onCopied={onCopied} />);

        expect(swr).toHaveBeenCalledWith('/audits/evidence-requests?auditId=a-9');
        // The chosen audit's title wraps: two years of one audit differ only at its end (4UH).
        const picker = document.getElementById('copy-forward-from')!;
        expect(picker).toHaveTextContent('FY2025');
        expect(picker).toHaveClass('h-auto');
        const chosen = screen.getByText('FY2025', { selector: '#copy-forward-from *' });
        expect(chosen).toHaveClass('whitespace-normal', 'wrap-anywhere');
        expect(document.getElementById('copy-forward-count')?.textContent).toBe('1 of 2 chosen');
        expect(document.getElementById('copy-forward-pick-r-2')?.getAttribute('aria-checked')).toBe('false');
        // On a phone the status goes under the title rather than taking a column from it (4UH).
        const status = document.getElementById('copy-forward-pick-r-2')!.closest('label')!.lastElementChild!;
        expect(status).toHaveTextContent('Cancelled');
        expect(status).toHaveClass('max-md:basis-full');

        await act(async () => {
            fireEvent.click(document.getElementById('copy-forward-submit')!);
        });
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/t/acme/audits/evidence-requests/copy-forward',
            expect.objectContaining({ method: 'POST' }),
        );
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
            fromAuditId: 'a-9',
            toAuditId: 'a-1',
            requestIds: ['r-1'],
            // Template files come along by default (4Uf, decision 122).
            copyTemplates: true,
        });
        await waitFor(() => expect(document.getElementById('copy-forward-result')).not.toBeNull());
        expect(screen.getByText('Drafts created: 1')).toBeTruthy();
        expect(document.getElementById('copy-forward-adjusted')?.textContent).toContain('Lea');
        expect(onCopied).toHaveBeenCalled();
    });

    it('turning off "Copy template files" sends copyTemplates false', async () => {
        answer({ '/audits': { rows: audits, truncated: false }, '/audits/evidence-requests?auditId=a-9': priorRequests });
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ created: 1, createdIds: [], skipped: [], adjusted: [] }) });
        render(<CopyForwardModal open setOpen={jest.fn()} auditId="a-1" onCopied={jest.fn()} />);
        const toggle = document.getElementById('copy-forward-templates')!;
        expect(toggle.getAttribute('aria-checked')).toBe('true');
        fireEvent.click(toggle);
        await act(async () => {
            fireEvent.click(document.getElementById('copy-forward-submit')!);
        });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).copyTemplates).toBe(false);
    });

    it('ticking the cancelled request too sends both', async () => {
        answer({ '/audits': { rows: audits, truncated: false }, '/audits/evidence-requests?auditId=a-9': priorRequests });
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ created: 2, createdIds: [], skipped: [], adjusted: [] }) });
        render(<CopyForwardModal open setOpen={jest.fn()} auditId="a-1" onCopied={jest.fn()} />);
        fireEvent.click(document.getElementById('copy-forward-all')!);
        expect(document.getElementById('copy-forward-count')?.textContent).toBe('2 of 2 chosen');
        await act(async () => {
            fireEvent.click(document.getElementById('copy-forward-submit')!);
        });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).requestIds).toEqual(['r-1', 'r-2']);
    });

    it('with nothing ticked offers no copy, and with no other audit says so', () => {
        answer({ '/audits': { rows: audits, truncated: false }, '/audits/evidence-requests?auditId=a-9': priorRequests });
        const first = render(<CopyForwardModal open setOpen={jest.fn()} auditId="a-1" onCopied={jest.fn()} />);
        fireEvent.click(document.getElementById('copy-forward-none-btn')!);
        expect((document.getElementById('copy-forward-submit') as HTMLButtonElement).disabled).toBe(true);
        first.unmount();

        answer({ '/audits': { rows: [audits[0]], truncated: false } });
        render(<CopyForwardModal open setOpen={jest.fn()} auditId="a-1" onCopied={jest.fn()} />);
        expect(document.getElementById('copy-forward-no-prior')).not.toBeNull();
        expect(document.getElementById('copy-forward-list')).toBeNull();
    });
});
