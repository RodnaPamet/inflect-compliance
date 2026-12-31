/**
 * The ERP home shows the figures it was given and no others. A company with no
 * book, no period or nothing posted, and a reader without access to the books,
 * each gets a sentence and no number.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const t = (ns: string) => (key: string, params?: Record<string, unknown>) => {
        const v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en);
        if (typeof v !== 'string') return key;
        return Object.entries(params ?? {}).reduce((s, [p, val]) => s.replace(`{${p}}`, String(val)), v);
    };
    return { useTranslations: (ns: string) => t(ns), useLocale: () => 'en' };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp',
    useSearchParams: () => new URLSearchParams(''),
}));

import { ErpOverview } from '@/app/t/[tenantSlug]/(app)/erp/ErpOverview';
import type { ErpOverview as Data } from '@/app-layer/usecases/erp/overview';

const base: Data = {
    book: { id: 'b1', code: 'MAIN', entityLabel: 'Bakery OOD' },
    otherBooks: 0,
    window: { from: '2026-01', to: '2026-12' },
    tooLarge: false,
    currencies: [],
};
const show = (overview: Data | null) => render(<ErpOverview overview={overview} tenantSlug="acme" />).container;
const kpis = (c: HTMLElement) => c.querySelectorAll('[id^="erp-kpi-"]');

it('shows each currency of the book apart, named, with the way into the ledger', () => {
    const c = show({
        ...base,
        currencies: [
            { currency: 'BGN', accounts: 2, debit: '100.00', credit: '100.00', balanced: true },
            { currency: 'EUR', accounts: 3, debit: '1600.50', credit: '1600.00', balanced: false },
        ],
    });
    expect(c.textContent).toContain('MAIN · Bakery OOD');
    expect(c.querySelector('#erp-overview-scope')?.textContent).toContain('2026-01 to 2026-12');
    expect(kpis(c)).toHaveLength(8);
    expect(c.querySelector('#erp-kpi-debit-EUR')?.textContent).toContain('1,600.50');
    expect(c.querySelector('#erp-kpi-credit-EUR')?.textContent).toContain('1,600.00');
    expect(c.querySelector('#erp-kpi-debit-BGN')?.textContent).toContain('100.00');
    expect(c.querySelector('#erp-kpi-balance-BGN')?.textContent).toContain('Balanced');
    expect(c.querySelector('#erp-kpi-balance-EUR')?.textContent).toContain('Out of balance');
    expect(c.querySelector('#erp-open-ledger')?.getAttribute('href')).toBe('/t/acme/erp/ledger');
});

it.each<[string, Partial<Data>, string]>([
    ['no book', { book: null, window: null }, 'No books yet'],
    ['no period', { window: null }, 'No periods yet'],
    ['nothing posted', {}, 'No postings yet'],
])('a company with %s is told so, with no figure', (_name, over, title) => {
    const c = show({ ...base, ...over });
    expect(screen.getByText(title)).toBeTruthy();
    expect(kpis(c)).toHaveLength(0);
});

it('a book too large to total says so, with no figure', () => {
    const c = show({ ...base, window: null, tooLarge: true, otherBooks: 2 });
    expect(c.querySelector('#erp-overview-too-large')).not.toBeNull();
    expect(c.querySelector('#erp-overview-scope')).not.toBeNull();
    expect(kpis(c)).toHaveLength(0);
});

it('a reader without access to the books sees no figure and no ledger link', () => {
    const c = show(null);
    expect(c.querySelector('#erp-overview-forbidden')).not.toBeNull();
    expect(c.querySelector('#erp-open-ledger')).toBeNull();
    expect(kpis(c)).toHaveLength(0);
});
