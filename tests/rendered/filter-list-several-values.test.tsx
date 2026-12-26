/**
 * The filter bar says how many values were chosen. A page may give the word
 * for it ("2 Owners"). One that gives none used to get its label with an "s"
 * on the end: "3 Categorys", and the same "s" on a Bulgarian label.
 */
import { render, screen } from '@testing-library/react';
import { Circle } from 'lucide-react';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));

import { FilterList } from '@/components/ui/filter/filter-list';
import type { Filter } from '@/components/ui/filter/types';
import bg from '../../messages/bg.json';
import en from '../../messages/en.json';

const options = ['BACKLOG', 'UNSTARTED', 'STARTED'].map((value) => ({ value, label: value.toLowerCase() }));

function show(filter: Partial<Filter>, values: string[]) {
    render(
        <FilterList
            filters={[{ key: 'category', icon: Circle, label: 'Category', options, ...filter }]}
            activeFilters={[{ key: 'category', operator: 'IS_ONE_OF', values }]}
            onRemove={jest.fn()}
            onRemoveAll={jest.fn()}
        />,
    );
}

describe('several values of one filter', () => {
    it('are counted as values where the page gives no word of its own', () => {
        show({}, ['BACKLOG', 'UNSTARTED', 'STARTED']);
        expect(screen.getByText('3 values')).toBeInTheDocument();
        expect(screen.queryByText(/Categorys/)).toBeNull();
    });

    it('take the word the page gives', () => {
        show({ labelPlural: 'categories' }, ['BACKLOG', 'STARTED']);
        expect(screen.getByText('2 categories')).toBeInTheDocument();
    });

    it('one value is said by its own name', () => {
        show({}, ['STARTED']);
        expect(screen.getByText('started')).toBeInTheDocument();
    });

    it('both languages have the word', () => {
        expect(en.ui.filterList.severalValues).toBe('{count} values');
        expect(bg.ui.filterList.severalValues).toBe('{count} стойности');
    });
});
