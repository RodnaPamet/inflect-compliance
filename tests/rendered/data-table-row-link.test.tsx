/**
 * A link inside a row goes where it says by itself.
 *
 * The title of a row is a link, and the row has an action that opens the same page. A click on
 * the title used to do both: the page was asked for twice, and with Ctrl held it opened in a
 * new tab and in this one as well, or ticked the row where a click selects. The row's own
 * answer to a click is for the rest of the row.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';

import { createColumns, DataTable } from '@/components/ui/table';

const columns = createColumns<{ id: string; name: string; state: string }>([
    { id: 'name', header: 'Name', accessorKey: 'name', cell: ({ row }) => <a href={`#${row.original.id}`}>{row.original.name}</a> },
    { id: 'state', header: 'State', accessorKey: 'state' },
]);
const data = [{ id: 'a', name: 'Alpha', state: 'Open' }];

const show = (props: { selectionEnabled: boolean; virtualize: boolean }) => {
    const opened = jest.fn();
    render(<DataTable data={data} columns={columns} getRowId={(row) => row.id} onRowClick={opened} {...props} />);
    return opened;
};

describe.each([
    ['a plain table', false],
    ['a virtual one', true],
])('a link in a row of %s', (_, virtualize) => {
    beforeEach(() => {
        // A virtual table draws the rows that fit, and nothing has a size here.
        jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
        jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    });
    afterEach(() => jest.restoreAllMocks());

    it('opens alone, and the rest of the row opens the row', () => {
        const opened = show({ selectionEnabled: false, virtualize });
        fireEvent.click(screen.getByText('Alpha'));
        fireEvent.click(screen.getByText('Alpha'), { ctrlKey: true });
        expect(opened).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Open'));
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it('also on a double click, where a single one selects', () => {
        const opened = show({ selectionEnabled: true, virtualize });
        fireEvent.doubleClick(screen.getByText('Alpha'));
        expect(opened).not.toHaveBeenCalled();
        fireEvent.doubleClick(screen.getByText('Open'));
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it('selects nothing, and the rest of the row does', () => {
        show({ selectionEnabled: true, virtualize });
        const row = () => screen.getByText('Alpha').closest('[data-selected]');
        fireEvent.click(screen.getByText('Alpha'), { ctrlKey: true });
        fireEvent.click(screen.getByText('Alpha'));
        expect(row()).toHaveAttribute('data-selected', 'false');
        fireEvent.click(screen.getByText('Open'));
        expect(row()).toHaveAttribute('data-selected', 'true');
    });
});
