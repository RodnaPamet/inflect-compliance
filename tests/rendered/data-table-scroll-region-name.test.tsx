/**
 * The name of a table's scroll region (#6907).
 *
 * The box a table scrolls in is a landmark, so that a keyboard and a screen
 * reader reach it. It had one fixed name, and a page of several tables was a
 * list of landmarks nobody could tell apart (axe `landmark-unique`).
 *
 *   1. A caller names it, exactly, in both renderers.
 *   2. Without that, the table's own label (`resourceName`) names it, in the reader's language.
 *   3. A table with neither keeps the name it had.
 *   4. The rule axe holds a page of several tables to, with both ways of naming.
 */
/** @jest-environment jsdom */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const mock = jest.requireActual('../../__mocks__/next-intl.js') as {
        createTranslator: (input: { locale: string; messages: unknown; namespace: string }) => (key: string, params?: Record<string, unknown>) => string;
    } & Record<string, unknown>;
    const messages = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, unknown>;
    const held = new Map<string, unknown>();
    return {
        ...mock,
        useTranslations: (namespace: string) => {
            const key = `${mockLocale}:${namespace}`;
            if (!held.has(key)) held.set(key, mock.createTranslator({ locale: mockLocale, messages: messages[mockLocale], namespace }));
            return held.get(key);
        },
    };
});

import { createColumns, DataTable, type DataTableProps } from '@/components/ui/table';

interface Person {
    id: string;
    name: string;
}
const PEOPLE: Person[] = Array.from({ length: 3 }, (_, i) => ({ id: `p-${i}`, name: `Person ${i}` }));
const COLUMNS = createColumns<Person>([{ accessorKey: 'name', header: 'Name' }]);

const people = (plural: boolean) => (plural ? 'people' : 'person');
const table = (props: Partial<DataTableProps<Person>> = {}) => <DataTable<Person> data={PEOPLE} columns={COLUMNS} getRowId={(r) => r.id} selectionEnabled={false} virtualHeight={300} {...props} />;
const names = () => screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'));

beforeEach(() => {
    mockLocale = 'en';
});

describe.each([
    ['the standard table', false],
    ['the virtualized table', true],
])('the scroll region of %s', (_, virtualize) => {
    it('has the name its caller gives, exactly, before the label of its own', () => {
        render(table({ virtualize, 'aria-label': 'People on leave', resourceName: people }));
        expect(names()).toEqual(['People on leave']);
        expect(screen.getByRole('region')).toHaveAttribute('tabindex', '0');
    });

    it('is named after the label of the table where its caller names nothing', () => {
        render(table({ virtualize, resourceName: people }));
        expect(names()).toEqual(['Table contents: person (scrollable)']);
    });

    it('says so in Bulgarian too', () => {
        mockLocale = 'bg';
        // By one row: the plural is the form that follows a number ("50 риска").
        render(table({ virtualize, resourceName: (plural) => (plural ? 'риска' : 'риск') }));
        expect(names()).toEqual(['Съдържание на таблицата: риск (с превъртане)']);
    });

    it('keeps the name it had where the table has no label, or an empty one', () => {
        render(
            <>
                {table({ virtualize })}
                {table({ virtualize, resourceName: () => '' })}
            </>,
        );
        expect(names()).toEqual(['Table contents (scrollable)', 'Table contents (scrollable)']);
    });

    it('is told from the other tables of a page, by a name or by a label', async () => {
        const { container } = render(
            <main>
                <section aria-labelledby="away">
                    <h2 id="away">Away</h2>
                    {table({ virtualize, resourceName: people, 'aria-label': 'People: Away (scrollable)' })}
                </section>
                <section aria-labelledby="here">
                    <h2 id="here">Here</h2>
                    {table({ virtualize, resourceName: people })}
                </section>
                {table({ virtualize, resourceName: () => 'guests' })}
            </main>,
        );
        expect(await axe(container, { runOnly: ['landmark-unique', 'region', 'scrollable-region-focusable'] })).toHaveNoViolations();
    });
});
