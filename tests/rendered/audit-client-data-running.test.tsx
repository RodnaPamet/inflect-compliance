/**
 * How far an import of client data is (Infleqt Audit 6c), in both languages and
 * with the numbers in: one that takes ten minutes has to say more than that it runs.
 */
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';

let language: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const mock = jest.requireActual('../../__mocks__/next-intl');
    return {
        ...mock,
        useLocale: () => language,
        // The one that writes plurals and numbers as the real one does.
        useTranslations: (namespace: string) => mock.createTranslator({ locale: language, namespace, messages: jest.requireActual(`../../messages/${language}.json`) }),
    };
});

import { RunningPanel } from '@/app/t/[tenantSlug]/(app)/audits/datasets/[datasetId]/RunningPanel';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';

afterEach(cleanup);

function said(over: Partial<DatasetDetailView>): string {
    render(<RunningPanel dataset={{ status: 'LOADING', waiting: null, rowsChecked: 0, rowsTotal: 0, rowsStored: 0, ...over } as DatasetDetailView} />);
    return document.getElementById('client-data-running')!.textContent!.replace(/\u00a0/g, ' ');
}
const bar = () => screen.queryByRole('progressbar');

describe.each([
    ['en', 'Step 1 of 2', '1250000 rows read so far. Nothing is stored', '1,200,000 of 3,000,000 rows. About 3 minutes left.', 'You can leave this page.'],
    ['bg', 'Стъпка 1 от 2', 'Прочетени са 1250000 реда до момента. Нищо не се записва', '1 200 000 от 3 000 000 реда. Остават около 3 минути.', 'Можете да напуснете страницата.'],
] as const)('in %s', (locale, step, read, stored, leave) => {
    beforeEach(() => void (language = locale));

    it('the check says how many rows it read, and claims no share of a number nobody knows yet', () => {
        const text = said({ status: 'CHECKING', rowsChecked: 1_250_000 });
        expect(text).toContain(step);
        expect(text).toContain(read);
        expect(bar()!.getAttribute('aria-valuenow')).toBeNull();
    });

    it('the load says how far it is, how long it still takes, and that the person may leave', () => {
        const text = said({ rowsChecked: 3_000_000, rowsTotal: 3_000_000, rowsStored: 1_200_000 });
        expect(text).toContain(stored);
        expect(text).toContain(leave);
        expect(bar()!.getAttribute('aria-valuenow')).toBe('1200000');
    });

    it('no time is promised while nobody works on it', () => {
        const waiting = said({ rowsTotal: 3_000_000, rowsStored: 1_200_000, waiting: { until: '2027-01-06T05:30:00.000Z', quietHours: true } });
        expect(waiting).not.toMatch(/minutes|минути/);
        expect(waiting).toContain(':30');
    });
});
