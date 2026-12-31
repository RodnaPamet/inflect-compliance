/**
 * What a shared table says in Bulgarian where there is no number (#6919).
 *
 * A table hands its rows' name in the form that follows a number ("50 риска"),
 * because the pager needs it. Two shared sentences used the same word without a
 * number and so read "Няма намерени риска." and "Това премахва избраните риска
 * …". Bulgarian says both without the name; English keeps it.
 *
 * Read through the real formatter: the sentence takes the name as an argument
 * and leaves it out, which the global mock, a plain replace, would print raw.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';

let mockLocale: 'en' | 'bg' = 'bg';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));

import { useTranslations } from 'next-intl';

import { DataTable, createColumns } from '@/components/ui/table';

const COLUMNS = createColumns<{ id: string; name: string }>([{ id: 'name', header: 'Name', accessorKey: 'name' }]);

function emptyTable(locale: 'en' | 'bg', plural: string): void {
    mockLocale = locale;
    render(<DataTable data={[]} columns={COLUMNS} getRowId={(r) => r.id} resourceName={(many) => (many ? plural : 'one')} />);
}

describe('a shared table without rows', () => {
    it('says in Bulgarian that nothing was found, without the counted form', () => {
        emptyTable('bg', 'риска');
        expect(screen.getByText('Няма намерени записи.')).toBeInTheDocument();
        expect(screen.queryByText(/риска/)).toBeNull();
    });

    it('names the rows in English', () => {
        emptyTable('en', 'risks');
        expect(screen.getByText('No risks found.')).toBeInTheDocument();
    });
});

/** The bulk bar's question, as `bulk-action-bar.tsx` words it. */
function Question({ noun }: { noun: string }) {
    const t = useTranslations('common');
    return <p>{t('table.confirmDescription', { noun })}</p>;
}

describe('removing the chosen rows', () => {
    it('says in Bulgarian that everything chosen goes, without the counted form', () => {
        mockLocale = 'bg';
        render(<Question noun="риска" />);
        expect(screen.getByText('Това премахва всичко избрано от вашето работно пространство.')).toBeInTheDocument();
    });

    it('names them in English', () => {
        mockLocale = 'en';
        render(<Question noun="risks" />);
        expect(screen.getByText(/the selected risks/)).toBeInTheDocument();
    });
});
