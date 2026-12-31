/**
 * An electrical design's tables in its side panel (Islestone module A34e;
 * Islestone's `tests/rendered/electrical-tables.test.tsx`, sub-phase 4.6d, same
 * licensor; its owner decision 408), in English and Bulgarian: the Tables view
 * reads each string and each bill of materials line from the drawing, sets the
 * conductor margin, and downloads each table as a CSV made in the browser with
 * every formula neutralised, recorded before it is made. What could not be recorded gives no file. The
 * ticked strings and lines are handed to "Create work items" with their proposed
 * titles (A34f; decision 409).
 */
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));


import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import type { ElectricalPanelProps } from '@/components/pm/canvas/electrical/ElectricalPanel';
import { electricalTablesOf } from '@/lib/pm/electrical/tables';

import { BASIS, drawing, INVERTER, MODULE } from '../helpers/pm-electrical-drawing';
import { renderElectricalPanel } from '../helpers/pm-electrical-panel';
import { installFetch } from '../helpers/pm-timeline-harness';

const CABLE = { lengthM: 20, crossSectionMm2: '4', material: 'Cu', cableType: 'H1Z2Z2-K', cores: 1 };

function records() {
    const d = drawing()
        .symbol('shape:s1', 'pv-string', { ...MODULE, designation: '=S1', modulesInSeries: 10 })
        .symbol('shape:s2', 'pv-string', { ...MODULE, designation: 'S2', modulesInSeries: 10, workItemId: 'wi-1' })
        .symbol('shape:inv', 'inverter', { ...INVERTER, designation: 'INV1', mpptInputs: 2 })
        .wire('shape:w1', ['shape:s1', 'dc'], ['shape:inv', 'mppt-1'], 'DC', { ...CABLE, designation: 'W1' })
        .wire('shape:w2', ['shape:s2', 'dc'], ['shape:inv', 'mppt-2'], 'DC', { ...CABLE, designation: 'W2' })
        .build();
    return [
        { typeName: 'document', id: 'document:document', meta: { designBasis: BASIS, billOfMaterials: { conductorMarginPct: 10 } } },
        ...d.shapes.map((s) => ({ typeName: 'shape', ...s })),
        ...d.bindings.map((b) => ({ typeName: 'binding', ...b })),
        // An array layout (4.6e) placing four of S1's ten modules.
        {
            typeName: 'shape',
            id: 'shape:al1',
            type: 'islestone-array-layout',
            props: { designation: 'Roof A', rows: 1, columns: 4, orientation: 'portrait', strings: ['shape:s1'], cells: [1, 1, 1, 1], w: 172, h: 64 },
        },
    ];
}

/** The Tables view, open; `file` is the download the last button made. */
async function openTables(over: Partial<ElectricalPanelProps> = {}) {
    const file = { csv: '', name: '' };
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        file.csv = decodeURIComponent(this.href.replace(/^data:text\/csv;charset=utf-8,/, ''));
        file.name = this.download;
    });
    const props = renderElectricalPanel({ tables: electricalTablesOf(records()), billSettings: { conductorMarginPct: 10 }, ...over }, ['wi-1']);
    await act(async () => void fireEvent.click(screen.getByRole('radio', { name: mockLocale === 'bg' ? 'Таблици' : 'Tables' })));
    return { props, file };
}
const region = (name: string) => within(screen.getByRole('region', { name }));

beforeEach(() => {
    mockLocale = 'en';
    installFetch({ 'GET /work-items/refs': { body: { refs: [{ id: 'wi-1', access: 'read', key: 'WEB-7', title: 'Mount S2', stateName: 'Todo', stateCategory: 'UNSTARTED', assigneeId: null, dueDate: null }] } } });
});
afterEach(() => jest.restoreAllMocks());

describe('the Tables view', () => {
    it('lists each string with its input and figures, and each bill of materials line', async () => {
        const { props } = await openTables();
        const strings = region('String table');
        expect(strings.getAllByTestId('electrical-string-row').map((r) => r.getAttribute('data-shape-id'))).toEqual(['shape:s1', 'shape:s2']);
        expect(strings.getAllByText('INV1 MPPT 1')).toHaveLength(1);
        // S1's modules on the array layout, against the string's ten.
        const [s1, s2] = strings.getAllByTestId('electrical-string-row');
        expect(within(s1!).getByTestId('electrical-string-layouts')).toHaveTextContent('4 of 10 modules placed on array layouts');
        expect(within(s2!).queryByTestId('electrical-string-layouts')).toBeNull();
        const bill = region('Bill of materials');
        expect(bill.getByText('20 × PV module')).toBeInTheDocument();
        expect(bill.getByText('44 m × Cable, DC')).toBeInTheDocument();
        fireEvent.click(strings.getByRole('button', { name: 'Show S2 on the canvas' }));
        expect(props.onShowShapes).toHaveBeenCalledWith(['shape:s2']);
        expect(screen.getByRole('link', { name: 'Print view (opens in a new tab)' })).toHaveAttribute('href', '/t/acme/pm/pages/cv-1/print');
    });

    it('says of a cable that has no name and no values yet that nothing is given', async () => {
        const bare = drawing().symbol('shape:s1', 'pv-string', { ...MODULE, designation: 'S1' }).symbol('shape:inv', 'inverter', { ...INVERTER, designation: 'INV1' }).wire('shape:w1', ['shape:s1', 'dc'], ['shape:inv', 'mppt-1'], 'DC').build();
        await openTables({ tables: electricalTablesOf([...bare.shapes.map((s) => ({ typeName: 'shape', ...s })), ...bare.bindings.map((b) => ({ typeName: 'binding', ...b }))]) });
        expect(region('String table').getByText('Cables').nextElementSibling).toHaveTextContent(/^Not specified$/);
    });

    it('downloads the string table with its formulas neutralised and the commissioning columns empty, once it is recorded', async () => {
        const { props, file } = await openTables();
        fireEvent.click(region('String table').getByRole('button', { name: 'Download CSV' }));
        await waitFor(() => expect(file.name).toBe('roof-pv-string-table.csv'));
        expect(props.recordExport).toHaveBeenCalledWith('stringTable');
        const [header, first] = file.csv.split('\n');
        expect(header).toMatch(/^"String","Input","Module","Modules in series",/);
        expect(first).toMatch(/^"'=S1","INV1 MPPT 1",/);
        expect(first).toMatch(/,"","",""$/);
    });

    it('makes no file of what could not be recorded', async () => {
        const { props, file } = await openTables({ recordExport: jest.fn(async () => Promise.reject(new Error('offline'))) });
        fireEvent.click(region('Bill of materials').getByRole('button', { name: 'Download CSV' }));
        expect(await screen.findByText('The canvas could not be exported. Try again.')).toBeInTheDocument();
        expect(props.recordExport).toHaveBeenCalledWith('billOfMaterials');
        expect(file.name).toBe('');
    });

    it('sets the conductor margin, which a reader cannot', async () => {
        const { props } = await openTables();
        const margin = screen.getByRole('textbox', { name: 'Conductor margin (%)' });
        fireEvent.change(margin, { target: { value: '15' } });
        fireEvent.blur(margin);
        expect(props.onMarginChange).toHaveBeenCalledWith(15);
    });

    it('gives a reader the tables and their files, and no margin to change', async () => {
        await openTables({ editable: false });
        expect(screen.getByRole('textbox', { name: 'Conductor margin (%)' })).toBeDisabled();
        expect(region('String table').getByRole('button', { name: 'Download CSV' })).toBeEnabled();
    });

    it("makes work items from the ticked strings and lines, a string's only while it is linked to none", async () => {
        const items = { mayLink: true, mayCreate: true, room: 1, onLink: jest.fn(), onUnlink: jest.fn(), onCreateFrom: jest.fn(), onCreate: jest.fn() };
        await openTables({ items });
        expect(await region('String table').findByText('WEB-7')).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: 'Choose S2 for work items' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Create work items' })).toBeDisabled();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose =S1 for work items' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose 20 × PV module for work items' }));
        // Past what the canvas takes: said, and not made.
        expect(screen.getByRole('button', { name: 'Create work items (2)' })).toBeDisabled();
        expect(screen.getByText('This canvas takes 1 more work item.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose =S1 for work items' }));
        fireEvent.click(screen.getByRole('button', { name: 'Create work items (1)' }));
        expect(items.onCreate).toHaveBeenCalledWith([{ line: expect.stringMatching(/^pv-module-[0-9a-f]{8}$/), title: 'Supply 20 × PV module: Acme M400' }]);

        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose =S1 for work items' }));
        fireEvent.click(screen.getByRole('button', { name: 'Create work items (1)' }));
        expect(items.onCreate).toHaveBeenLastCalledWith([{ shapeId: 'shape:s1', title: 'Mount and connect string =S1 (10 × Acme M400)' }]);
    });

    it('offers no item to a person who may not make one here', async () => {
        await openTables();
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(screen.queryByRole('button', { name: /Create work items/ })).toBeNull();
    });

    it("shows a Bulgarian reader decimal commas, and gives them a file under a byte-order mark with the numbers as they are stored", async () => {
        mockLocale = 'bg';
        const { file } = await openTables();
        expect(screen.getAllByText('406,26 V')).toHaveLength(2);
        fireEvent.click(screen.getByTestId('electrical-string-table-csv'));
        await waitFor(() => expect(file.csv).not.toBe(''));
        expect(file.csv.startsWith('\uFEFF"')).toBe(true);
        expect(file.csv.split('\n')[1]).toContain('"406.26"');
        expect(file.name).toMatch(/^roof-pv-[\p{Script=Cyrillic}-]+\.csv$/u);
    });
});
