/**
 * An electrical design's side panel (Islestone module A34e; Islestone's
 * `tests/rendered/electrical-panel.test.tsx`, sub-phase 4.6a, same licensor; its
 * owner decisions 401, 403, 404, 411 and 413): the palette places each symbol
 * and turns the conductor tool on; the inspector reads the one selected symbol,
 * conductor or title block, its typed values with their units, marks the values
 * a check needs and counts the missing ones, keeps a value only within its
 * bounds, takes an emptied value off the shape, and is read-only for a reader;
 * the line style changes only while no conductor is drawn. A symbol's work item
 * (A34f; 4.6d, decision 409) is read as this reader may see it, and linked,
 * unlinked or made only where the canvas offers it and has room.
 */
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());

import { cleanup, fireEvent, screen, within } from '@testing-library/react';

import { optionKey, parseFieldNumber } from '@/lib/pm/electrical/equipment';
import { ELECTRICAL_SYMBOL_IDS, symbolFields } from '@/lib/pm/electrical/spec';

import { renderElectricalPanel as panel } from '../helpers/pm-electrical-panel';
import { installFetch } from '../helpers/pm-timeline-harness';

const REF = { id: 'wi-1', access: 'read', key: 'WEB-7', title: 'Mount S2', stateName: 'Todo', stateCategory: 'UNSTARTED', assigneeId: null, dueDate: null };
beforeEach(() => void installFetch({ 'GET /electrical-equipment': { body: { entries: [], limit: 2000 } }, 'GET /work-items/refs': { body: { refs: [REF, { id: 'wi-2', access: 'none' }] } } }));

const INVERTER = { kind: 'symbol' as const, id: 'shape:inv1', props: { symbol: 'inverter' as const, designation: 'INV1', ratedAcPowerKw: 5 } };

describe('the palette', () => {
    it('offers every symbol, grouped, beside the conductor and the title block, and places the one pressed', () => {
        const props = panel();
        const palette = screen.getByRole('region', { name: 'Symbols' });
        expect(within(palette).getAllByRole('button').length).toBe(ELECTRICAL_SYMBOL_IDS.length + 2);
        expect(within(palette).getByRole('group', { name: 'Conversion' })).toBeInTheDocument();
        fireEvent.click(within(palette).getByRole('button', { name: 'Hybrid inverter' }));
        expect(props.onPlace).toHaveBeenCalledWith('hybrid-inverter');
    });

    it('turns the conductor tool on and says when it is on', () => {
        const props = panel({ conductorToolActive: true });
        const button = screen.getByRole('button', { name: 'Conductor' });
        expect(button).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(button);
        expect(props.onConductorTool).toHaveBeenCalled();
    });

    it('is not offered to a reader', () => {
        panel({ editable: false });
        expect(screen.queryByRole('region', { name: 'Symbols' })).toBeNull();
    });
});

describe('the inspector', () => {
    it('shows the values of what is selected beside the symbols, not past the last of them', () => {
        panel({ selection: INVERTER, selectedCount: 1 });
        const symbols = screen.getByTestId('electrical-palette').parentElement!;
        expect(symbols).toHaveClass('overflow-y-auto');
        expect(symbols).not.toContainElement(screen.getByTestId('electrical-inspector'));
    });

    it('asks for one selection', () => {
        panel({ selectedCount: 2 });
        expect(screen.getByText('Select one symbol, conductor or array layout to see its values.')).toBeInTheDocument();
    });

    it("reads a symbol's fields with their units, and counts the values the checks need that are missing", () => {
        panel({ selection: INVERTER, selectedCount: 1 });
        const inspector = screen.getByRole('region', { name: 'Inverter' });
        expect(within(inspector).getByLabelText('Rated AC power (kW)')).toHaveValue('5');
        expect(within(inspector).getByLabelText('Maximum DC voltage (V)')).toHaveValue('');
        const needed = symbolFields('inverter').filter((f) => f.neededForChecks).length;
        expect(within(inspector).getByRole('status')).toHaveTextContent(`${needed - 1} values the checks need are not filled in.`);
        expect(within(inspector).getAllByText('Needed for checks').length).toBe(needed);
    });

    it('keeps a value only within its bounds, and takes an emptied one off the shape', () => {
        const props = panel({ selection: INVERTER, selectedCount: 1 });
        const mppt = screen.getByLabelText('MPPT inputs');
        fireEvent.change(mppt, { target: { value: '33' } });
        fireEvent.blur(mppt);
        expect(screen.getByText('Between 1 and 32.')).toBeInTheDocument();
        fireEvent.change(mppt, { target: { value: '1.5' } });
        fireEvent.blur(mppt);
        expect(screen.getByText('A whole number.')).toBeInTheDocument();
        expect(props.onChange).not.toHaveBeenCalled();
        fireEvent.change(mppt, { target: { value: '4' } });
        fireEvent.blur(mppt);
        expect(props.onChange).toHaveBeenLastCalledWith('shape:inv1', { mpptInputs: 4 });
        const power = screen.getByLabelText('Rated AC power (kW)');
        fireEvent.change(power, { target: { value: '' } });
        fireEvent.blur(power);
        expect(props.onChange).toHaveBeenLastCalledWith('shape:inv1', { ratedAcPowerKw: undefined });
        const designation = screen.getByLabelText('Designation');
        fireEvent.change(designation, { target: { value: '  INV2 ' } });
        fireEvent.keyDown(designation, { key: 'Enter' });
        fireEvent.blur(designation);
        expect(props.onChange).toHaveBeenLastCalledWith('shape:inv1', { designation: 'INV2' });
    });

    it('turns a symbol a quarter', () => {
        const props = panel({ selection: INVERTER, selectedCount: 1 });
        fireEvent.click(screen.getByRole('button', { name: 'Turn a quarter' }));
        expect(props.onTurn).toHaveBeenCalledWith('shape:inv1');
    });

    it("reads a conductor's route, system and fields, and marks the three a check needs", () => {
        panel({
            selection: { kind: 'conductor', id: 'shape:w1', props: { start: { x: 0, y: 0 }, end: { x: 0, y: 10 }, route: 'straight', system: 'DC', designation: 'W1', lengthM: 18 } },
            selectedCount: 1,
        });
        const inspector = screen.getByRole('region', { name: 'Conductor' });
        expect(within(inspector).getByLabelText('Length (m)')).toHaveValue('18');
        expect(within(inspector).getByRole('status')).toHaveTextContent('2 values the checks need are not filled in.');
        expect(within(inspector).getByText('Route')).toBeInTheDocument();
    });

    it('is read-only for a reader', () => {
        panel({ editable: false, selection: INVERTER, selectedCount: 1 });
        expect(screen.getByLabelText('Rated AC power (kW)')).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Turn a quarter' })).toBeNull();
    });
});

describe("a symbol's work item", () => {
    const linked = (workItemId?: string) => ({ selection: { ...INVERTER, props: { ...INVERTER.props, workItemId } }, selectedCount: 1 });
    const offer = (over: object = {}) => ({ mayLink: true, mayCreate: true, room: 3, onLink: jest.fn(), onUnlink: jest.fn(), onCreateFrom: jest.fn(), onCreate: jest.fn(), ...over });
    const section = async () => within(await screen.findByRole('region', { name: 'Work item' }));

    it('is linked or made where there is none, as the canvas offers it and has room', async () => {
        const { items } = panel({ ...linked(), items: offer() });
        fireEvent.click((await section()).getByRole('button', { name: 'Link…' }));
        fireEvent.click((await section()).getByRole('button', { name: 'Create work item' }));
        expect([items.onLink, items.onCreateFrom].map((f) => jest.mocked(f).mock.calls)).toEqual([[['shape:inv1']], [['shape:inv1']]]);
        cleanup();
        panel({ ...linked(), items: offer({ room: 0 }) });
        expect((await section()).getByRole('button', { name: 'Link…' })).toBeDisabled();
        expect((await section()).getByText('This canvas already holds as many work items as it can.')).toBeInTheDocument();
        cleanup();
        panel({ ...linked(), items: offer({ mayLink: false, mayCreate: false }) });
        expect(screen.queryByRole('region', { name: 'Work item' })).toBeNull();
    });

    it('is a link to its page and taken off, and says "No access" of one the reader cannot see', async () => {
        const { items } = panel({ ...linked('wi-1'), items: offer() }, ['wi-1']);
        expect(await screen.findByRole('link', { name: /WEB-7/ })).toHaveAttribute('href', '/t/acme/pm/work-items/WEB-7');
        fireEvent.click((await section()).getByRole('button', { name: 'Unlink' }));
        expect(items.onUnlink).toHaveBeenCalledWith('shape:inv1');
        cleanup();
        panel({ ...linked('wi-2'), editable: false, items: offer() }, ['wi-2']);
        expect(await screen.findByText('No access')).toBeInTheDocument();
        expect((await section()).queryByRole('button')).toBeNull();
    });
});

describe('the title block', () => {
    it('is placed from the palette, and its fields are edited', () => {
        const props = panel({ selection: { kind: 'titleBlock', id: 'shape:tb', props: { project: 'House', site: '', designer: '', revision: 'A', date: '' } }, selectedCount: 1 });
        fireEvent.click(screen.getByRole('button', { name: 'Title block' }));
        expect(props.onPlaceTitleBlock).toHaveBeenCalled();
        const site = screen.getByRole('textbox', { name: 'Site' });
        fireEvent.change(site, { target: { value: 'Sofia' } });
        fireEvent.blur(site);
        expect(props.onChange).toHaveBeenCalledWith('shape:tb', { site: 'Sofia' });
    });
});

describe('the parsing', () => {
    it('reads a typed number against its field', () => {
        const spec = { kind: 'number' as const, unit: 'V' as const, min: 0, max: 1500 };
        expect(parseFieldNumber('12,5', spec)).toEqual({ ok: true, value: 12.5 });
        expect(parseFieldNumber('', spec)).toEqual({ ok: true, value: undefined });
        expect(parseFieldNumber('1e3', spec)).toEqual({ ok: false, problem: 'number' });
        expect(parseFieldNumber('1501', spec)).toEqual({ ok: false, problem: 'range' });
        expect(parseFieldNumber('2.5', { ...spec, integer: true })).toEqual({ ok: false, problem: 'whole' });
    });

    it("names an option's message key", () => {
        expect(optionKey('lead-acid')).toBe('leadAcid');
        expect(optionKey('1+2')).toBe('v1Plus2');
        expect(optionKey('TN-C-S')).toBe('TNCS');
    });
});

describe('the line style (4.6h)', () => {
    it('offers single-line and multi-line while the drawing holds no conductor, and changes it on request', () => {
        const onChange = jest.fn();
        panel({ lineStyle: { value: 'singleLine', changeable: true, onChange } });
        const section = screen.getByRole('region', { name: 'Line style' });
        expect(within(section).getByRole('radio', { name: 'Single-line' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(within(section).getByRole('radio', { name: 'Multi-line' }));
        expect(onChange).toHaveBeenCalledWith('multiLine');
    });

    it('says why it cannot change once the drawing holds a conductor, and only reads it to a reader', () => {
        panel({ lineStyle: { value: 'multiLine', changeable: false, onChange: jest.fn() } });
        let section = screen.getByRole('region', { name: 'Line style' });
        expect(within(section).queryByRole('radio')).toBeNull();
        expect(within(section).getByText('Multi-line')).toBeInTheDocument();
        expect(within(section).getByText("Remove the drawing's conductors to change its line style.")).toBeInTheDocument();
        cleanup();
        panel({ editable: false, lineStyle: { value: 'multiLine', changeable: true, onChange: jest.fn() } });
        section = screen.getByRole('region', { name: 'Line style' });
        expect(within(section).queryByRole('radio')).toBeNull();
        expect(within(section).queryByText("Remove the drawing's conductors to change its line style.")).toBeNull();
    });
});
