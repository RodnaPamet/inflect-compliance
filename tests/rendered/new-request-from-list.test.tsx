/**
 * Infleqt Audit 3d (#6239, owner decision 72) — the all-requests list's own
 * "Request" button asks which audit first.
 *
 *   • only open audits are offered, newest first: a completed or cancelled
 *     audit takes no new request;
 *   • nothing is fetched until the button is pressed;
 *   • with no open audit the chooser says so and offers nothing to continue to;
 *   • Continue opens the request form for the chosen audit, and stays disabled
 *     until one is chosen.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    return {
        useTranslations: (ns: string) => (key: string) => {
            const v = walk(walk(en, ns), key);
            return typeof v === 'string' ? v : key;
        },
        useLocale: () => 'en',
    };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
// The audit picker as plain buttons, one per offered option, in order.
jest.mock('@/components/ui/combobox', () => ({
    Combobox: (props: {
        id: string;
        options?: { value: string; label: string }[];
        setSelected: (o: { value: string; label: string }) => void;
    }) => (
        <div data-testid={props.id}>
            {(props.options ?? []).map((o) => (
                <button key={o.value} type="button" data-testid={`audit-option-${o.value}`} onClick={() => props.setSelected(o)}>
                    {o.label}
                </button>
            ))}
        </div>
    ),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormModal', () => ({
    RequestFormModal: (props: { auditId: string }) => <div data-testid="request-form">{props.auditId}</div>,
}));

import {
    NewRequestFromList,
    openAuditChoices,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/NewRequestFromList';

const AUDITS = [
    { id: 'old', title: 'FY2024', status: 'IN_PROGRESS', createdAt: '2024-01-10T00:00:00Z' },
    { id: 'done', title: 'FY2025 (closed)', status: 'COMPLETED', createdAt: '2025-01-10T00:00:00Z' },
    { id: 'cancelled', title: 'Dropped', status: 'CANCELLED', createdAt: '2025-06-10T00:00:00Z' },
    { id: 'new', title: 'FY2026', status: 'PLANNED', createdAt: '2026-01-10T00:00:00Z' },
];

afterEach(() => {
    cleanup();
    swr.mockReset();
});

describe('openAuditChoices', () => {
    it('keeps the open audits, newest first', () => {
        expect(openAuditChoices(AUDITS).map((a) => a.id)).toEqual(['new', 'old']);
    });
});

describe('NewRequestFromList', () => {
    it('fetches nothing until pressed, then offers the open audits newest first', () => {
        swr.mockImplementation((key: string | null) => ({ data: key ? AUDITS : undefined }));
        render(<NewRequestFromList tenantSlug="acme" onSaved={jest.fn()} />);
        expect(swr.mock.calls.every(([key]) => key === null)).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: 'Request' }));
        const offered = screen.getAllByTestId(/^audit-option-/).map((el) => el.textContent);
        expect(offered).toEqual(['FY2026', 'FY2024']);
    });

    it('opens the request form for the chosen audit, and not before one is chosen', () => {
        swr.mockImplementation((key: string | null) => ({ data: key ? { rows: AUDITS, truncated: false } : undefined }));
        render(<NewRequestFromList tenantSlug="acme" onSaved={jest.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Request' }));

        const proceed = document.getElementById('evidence-requests-new-continue') as HTMLButtonElement;
        expect(proceed.disabled).toBe(true);
        fireEvent.click(screen.getByTestId('audit-option-old'));
        expect(proceed.disabled).toBe(false);
        fireEvent.click(proceed);
        expect(screen.getByTestId('request-form').textContent).toBe('old');
    });

    it('says so when there is no open audit', () => {
        swr.mockImplementation((key: string | null) => ({ data: key ? [AUDITS[1], AUDITS[2]] : undefined }));
        render(<NewRequestFromList tenantSlug="acme" onSaved={jest.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Request' }));
        expect(document.getElementById('evidence-requests-new-no-audit')).not.toBeNull();
        expect(screen.queryAllByTestId(/^audit-option-/)).toHaveLength(0);
        expect((document.getElementById('evidence-requests-new-continue') as HTMLButtonElement).disabled).toBe(true);
    });
});
