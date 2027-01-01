/**
 * @jest-environment jsdom
 *
 * A request reopened after its file was imported (F3 order 1), on the page of each
 * piece of work that stands on the data: which data, what happened and when, and what
 * to do next, in both languages.
 */
import * as React from 'react';
import { axe } from 'jest-axe';
import { cleanup, render } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/inventory',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
}));
let mockAnswers: Record<string, unknown>;
const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => ({ data: key ? mockAnswers[key] : undefined, error: undefined, mutate: mockMutate }) }));

import { AgeingClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/ageing/[runId]/AgeingClient';
import { ComparisonClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/comparison/[runId]/ComparisonClient';
import { CountDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/CountDetailClient';
import { CutoffClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/cut-off/[testId]/CutoffClient';
import { ValuationClient } from '@/app/t/[tenantSlug]/(app)/audits/inventory/valuation/[runId]/ValuationClient';
import { MarginClient } from '@/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginClient';
import { marginResultsPath } from '@/app/t/[tenantSlug]/(app)/audits/profitability/_components/margin-ui';
import type { ReopenedUnder } from '@/lib/audit-datasets/request-reopened';
import { ageingView } from '../helpers/ageing';
import { comparisonView } from '../helpers/comparison';
import { cutoffPage, cutoffView } from '../helpers/cutoff';
import { marginPage, marginView } from '../helpers/margin';
import { reopenedUnder } from '../helpers/request-reopened';
import { countView, sheetView } from '../helpers/stock-count';
import { runView } from '../helpers/valuation';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const RUN = '/audits/inventory/runs/r-1';
const PAGES: ReadonlyArray<[name: string, answers: (requestsReopened: ReopenedUnder[], may: boolean) => Record<string, unknown>, page: React.ReactElement]> = [
    ['a test count', (requestsReopened, may) => ({ '/audits/inventory/counts/c-1': countView({ requestsReopened, can: { count: may, setAside: may, print: true } }), '/audits/inventory/counts/c-1/sheet': sheetView() }), <CountDetailClient key="c" tenantSlug="acme" countId="c-1" />],
    ['a valuation', (requestsReopened, may) => ({ [RUN]: runView({ requestsReopened, can: { record: may, review: false, export: may } }) }), <ValuationClient key="v" tenantSlug="acme" runId="r-1" />],
    ['slow-moving stock', (requestsReopened, may) => ({ [RUN]: ageingView({ requestsReopened, can: { record: may, review: false, export: may } }) }), <AgeingClient key="a" tenantSlug="acme" runId="r-1" />],
    ['a comparison', (requestsReopened, may) => ({ [RUN]: comparisonView({ requestsReopened, can: { record: may, review: false, export: may } }) }), <ComparisonClient key="m" tenantSlug="acme" runId="r-1" />],
    ['a margin', (requestsReopened, may) => ({ [RUN]: marginView({ requestsReopened, can: { record: may, review: false, export: may } }), [marginResultsPath('r-1')]: marginPage() }), <MarginClient key="g" tenantSlug="acme" runId="r-1" />],
    ['a cut-off test', (requestsReopened, may) => ({ '/audits/inventory/cut-off/t-1': cutoffView({ requestsReopened, can: { record: may, review: false, setAside: may } }), '/audits/inventory/cut-off/t-1/documents': cutoffPage() }), <CutoffClient key="t" tenantSlug="acme" testId="t-1" />],
];
const words = () => (mockLocale === 'en' ? en : bg).auditDatasets.reopened;
const notices = () => [...document.querySelectorAll('[id^="request-reopened-"]')];
const textOf = (el: Element) => (el.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');

afterEach(cleanup);

describe.each(['en', 'bg'] as const)('in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it.each(PAGES)('%s says it of each of its data, and nothing when there is nothing to say', async (_name, answers, page) => {
        mockAnswers = answers([], true);
        render(page);
        expect(notices()).toEqual([]);
        cleanup();

        mockAnswers = answers([reopenedUnder(), reopenedUnder({ dataset: { id: 'd-5', label: 'Movements 2025' }, request: { id: 'rq-8', number: 8, title: 'Movements' }, state: 'ACCEPTED_AGAIN', added: 2 })], true);
        render(page);
        const [back, again] = notices() as [Element, Element];
        expect(notices()).toHaveLength(2);
        expect(textOf(back)).toContain('Stock at year end. ');
        expect(textOf(back)).toContain('R-7 (Stock list)');
        expect(textOf(back)).toContain(`${words().next.SENT_BACK} ${words().next.work}`);
        expect([...back.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/t/acme/audits/datasets/d-1', '/t/acme/audits/requests/rq-7']);
        expect(textOf(again)).toContain(locale === 'en' ? 'added 2 files or links.' : 'добавил 2 файла или връзки.');
        expect(textOf(again)).toContain(words().next.ACCEPTED_AGAIN);
        expect(document.body.innerHTML).not.toMatch(/reopened\.|\{\w+\}/);
        expect(await axe(back)).toHaveNoViolations();
    });

    it.each(PAGES)('%s tells somebody who cannot import what happened, and not what to import', (_name, answers, page) => {
        mockAnswers = answers([reopenedUnder(), reopenedUnder({ dataset: { id: 'd-5', label: 'Movements 2025' }, state: 'CANCELLED' })], false);
        render(page);
        expect(notices().map((one) => textOf(one).includes(words().title))).toEqual([true, true]);
        for (const next of Object.values(words().next)) expect(textOf(document.body)).not.toContain(next);
    });
});

it('has no long dash in its words, and never says that the data is wrong', () => {
    expect(JSON.stringify([en.auditDatasets.reopened, bg.auditDatasets.reopened])).not.toMatch(/[–—]|wrong|incorrect|греш|невер/i);
});
