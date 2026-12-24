/** @jest-environment jsdom */

/**
 * The trust center page's account of signed agents: which operator, how many
 * visits, and an empty state that does not claim no bot ever came.
 */
import { render, screen, within } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
/** The real catalogue; next-intl is ESM, so its plural form is read here. */
jest.mock('next-intl', () => {
    const { catalogValue } = jest.requireActual('../helpers/catalog-translator');
    return {
        useTranslations: (ns: string) => (key: string, values: Record<string, string | number> = {}) =>
            (catalogValue(mockLocale, `${ns}.${key}`) as string)
                .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, name: string, one: string, other: string) =>
                    (values[name] === 1 ? one : other).replace('#', String(values[name])),
                )
                .replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole)),
    };
});

import { AgentVisitsAdmin } from '@/app/t/[tenantSlug]/(app)/admin/trust-center/AgentVisitsAdmin';
import type { AgentVisitSummary } from '@/app-layer/usecases/trust-center';

const NONE: AgentVisitSummary = { days: 30, totalVisits: 0, operators: [], moreOperators: 0, otherVisits: 0 };

const show = (summary: AgentVisitSummary, locale: 'en' | 'bg' = 'en') => {
    mockLocale = locale;
    return render(<AgentVisitsAdmin summary={summary} />);
};

it('says nobody signed, not that nobody came', () => {
    show(NONE);
    expect(screen.getByRole('heading', { name: 'Signed agent visits' })).toBeVisible();
    expect(screen.getByText(/No signed agent has visited in the last 30 days\. .*do not sign are not counted here/)).toBeVisible();
    expect(screen.queryByRole('list')).toBeNull();
});

it('lists each operator with its count, and says what the list leaves out', () => {
    show({
        ...NONE,
        totalVisits: 45,
        operators: [
            { origin: 'https://agent.example', visits: 30 },
            { origin: 'https://crawler.example', visits: 1 },
        ],
        moreOperators: 3,
        otherVisits: 7,
    });
    expect(screen.getByText('45 visits in the last 30 days')).toBeVisible();
    const rows = within(screen.getByRole('list')).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual([
        'https://agent.example30 visits',
        'https://crawler.example1 visit',
        "Operators past a day's limit, not named7 visits",
    ]);
    expect(screen.getByText(/3 more operators are not listed\./)).toBeVisible();
    // An operator published its own address, and this page does not vouch for it.
    expect(screen.queryByRole('link')).toBeNull();
});

it('reads the same in Bulgarian', () => {
    show({ ...NONE, totalVisits: 2, operators: [{ origin: 'https://agent.example', visits: 2 }] }, 'bg');
    expect(screen.getByText('2 посещения през последните 30 дни')).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent('2 посещения');
});
