/**
 * The array layout and the plan in an electrical design's side panel (Islestone
 * module A34e; Islestone's `tests/rendered/electrical-layout.test.tsx`, sub-phase
 * 4.6e, same licensor; its owner decision 414): the inspector reads the one
 * selected layout's grid and values and sends a change, says when the layout
 * cannot take one, puts a pressed module (or every module) in the chosen string
 * and moves between modules by keys alone, offers "Apply tilt and azimuth to its
 * strings" and says what it changed, and names the equipment library's entry its
 * module was copied from (#6913); the plan places a layout, turns the
 * measuring tool on, sets the scale from the measured line's length, takes a
 * typed scale, takes underlays and locks or unlocks them (A34i), and is
 * read-only for a reader.
 */
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';

import type { ElectricalPanelProps } from '@/components/pm/canvas/electrical/ElectricalPanel';
import type { ArrayLayoutShapeProps } from '@/lib/pm/electrical/array-layout-spec';

import { planProps as plan, renderElectricalPanel } from '../helpers/pm-electrical-panel';
import { installFetch } from '../helpers/pm-timeline-harness';

const LAYOUT: ArrayLayoutShapeProps = {
    designation: 'Roof A',
    rows: 2,
    columns: 3,
    orientation: 'portrait',
    strings: ['shape:pv1'],
    cells: [1, 1, 1, 0, 0, 0],
    w: 167,
    h: 171,
    tiltDeg: 30,
    azimuthDeg: 180,
};
const STRINGS = [
    { id: 'shape:pv1', designation: 'PV1' },
    { id: 'shape:pv2', designation: 'PV2' },
];

const MODULE = { id: 'eq-1', kind: 'pv-module', manufacturer: 'Example Solar', model: 'ES-440', version: 1, updatedAt: '2026-12-01T00:00:00.000Z', remark: null, values: { moduleWidthMm: 1134, moduleHeightMm: 1762 } };
beforeEach(() => void installFetch({ 'GET /electrical-equipment': { body: { entries: [MODULE], limit: 2000 } }, 'GET /electrical-equipment/eq-1': { body: MODULE } }));

const panel = (over: Partial<ElectricalPanelProps> = {}) =>
    renderElectricalPanel({ selection: { kind: 'arrayLayout', id: 'shape:al1', props: LAYOUT }, selectedCount: 1, layoutStrings: STRINGS, ...over });

describe('the array layout in the inspector', () => {
    it("reads the layout's grid and values, and sends a change", () => {
        const props = panel();
        const inspector = screen.getByRole('region', { name: 'Array layout' });
        expect(within(inspector).getByLabelText('Designation')).toHaveValue('Roof A');
        expect(within(inspector).getByLabelText('Rows')).toHaveValue('2');
        expect(within(inspector).getByLabelText('Columns')).toHaveValue('3');
        expect(within(inspector).getByLabelText('Tilt (°)')).toHaveValue('30');
        const rows = within(inspector).getByLabelText('Rows');
        fireEvent.change(rows, { target: { value: '4' } });
        fireEvent.blur(rows);
        expect(props.layout.onChange).toHaveBeenCalledWith('shape:al1', { rows: 4 });
        const gap = within(inspector).getByLabelText('Gap between rows (mm)');
        fireEvent.change(gap, { target: { value: '25' } });
        fireEvent.blur(gap);
        expect(props.layout.onChange).toHaveBeenCalledWith('shape:al1', { rowGapMm: 25 });
    });

    it('keeps rows and columns within their bounds, and says when the layout cannot take a change', () => {
        const props = panel({ layout: { onChange: jest.fn(() => false), onAssign: jest.fn(() => true), onApplyFacing: jest.fn(() => 0) } });
        const columns = screen.getByLabelText('Columns');
        fireEvent.change(columns, { target: { value: '101' } });
        fireEvent.blur(columns);
        expect(props.layout.onChange).not.toHaveBeenCalled();
        fireEvent.change(columns, { target: { value: '60' } });
        fireEvent.blur(columns);
        expect(props.layout.onChange).toHaveBeenCalledWith('shape:al1', { columns: 60 });
        expect(screen.getByRole('alert')).toHaveTextContent('An array layout holds at most 2000 modules.');
    });

    it("names every module's string, puts a pressed module in the chosen string and every module at once", () => {
        const props = panel();
        const grid = screen.getByRole('grid');
        const modules = within(grid).getAllByRole('button');
        expect(modules).toHaveLength(6);
        expect(modules[0]).toHaveAccessibleName('Row 1, module 1: PV1');
        expect(modules[4]).toHaveAccessibleName('Row 2, module 2: No string');
        fireEvent.click(modules[4]!);
        expect(props.layout.onAssign).toHaveBeenCalledWith('shape:al1', [4], 'shape:pv1');
        fireEvent.click(screen.getByRole('button', { name: 'Put all modules in PV1' }));
        expect(props.layout.onAssign).toHaveBeenCalledWith('shape:al1', [0, 1, 2, 3, 4, 5], 'shape:pv1');
    });

    it('moves between modules by keys alone, one module in the tab order', () => {
        panel();
        const modules = within(screen.getByRole('grid')).getAllByRole('button');
        expect(modules.filter((m) => m.tabIndex === 0)).toHaveLength(1);
        modules[0]!.focus();
        fireEvent.keyDown(modules[0]!, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(modules[1]);
        fireEvent.keyDown(modules[1]!, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(modules[4]);
        fireEvent.keyDown(modules[4]!, { key: 'End' });
        expect(document.activeElement).toBe(modules[5]);
        fireEvent.keyDown(modules[5]!, { key: 'Home' });
        expect(document.activeElement).toBe(modules[3]);
        // Past the edge: focus stays.
        fireEvent.keyDown(modules[3]!, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(modules[3]);
    });

    it('says a string that has left the drawing', () => {
        panel({ layoutStrings: [STRINGS[1]!] });
        expect(within(screen.getByRole('grid')).getAllByRole('button')[0]).toHaveAccessibleName('Row 1, module 1: Removed string');
    });

    it('applies the facing to its strings and says how many changed', () => {
        const props = panel();
        fireEvent.click(screen.getByRole('button', { name: 'Apply tilt and azimuth to its strings' }));
        expect(props.layout.onApplyFacing).toHaveBeenCalledWith('shape:al1');
        expect(screen.getByTestId('electrical-layout-applied')).toBeInTheDocument();
    });

    it('is read-only for a reader', () => {
        const props = panel({ editable: false });
        expect(screen.getByLabelText('Rows')).toBeDisabled();
        fireEvent.click(within(screen.getByRole('grid')).getAllByRole('button')[4]!);
        expect(props.layout.onAssign).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Apply tilt and azimuth to its strings' })).toBeNull();
    });
});

describe("the array layout's module from the equipment library (#6913)", () => {
    const from = (equipmentId?: string, over: Partial<ElectricalPanelProps> = {}) =>
        panel({ selection: { kind: 'arrayLayout', id: 'shape:al1', props: { ...LAYOUT, manufacturer: 'Example Solar', model: 'ES-440', moduleWidthMm: 1134, moduleHeightMm: 1700, equipmentId } }, ...over });
    const section = async () => within(await screen.findByRole('region', { name: 'Equipment library' }));

    it('is offered, saying what is copied, and a layout too large said before is no longer said once it is', async () => {
        const onChange = jest.fn((_id: string, change: object) => !('columns' in change));
        from(undefined, { layout: { onChange, onAssign: jest.fn(() => true), onApplyFacing: jest.fn(() => 0) } });
        const columns = screen.getByLabelText('Columns');
        fireEvent.change(columns, { target: { value: '60' } });
        fireEvent.blur(columns);
        expect(screen.getByTestId('electrical-layout-too-many')).toBeInTheDocument();
        const picker = (await section()).getByRole('combobox', { name: /From the library/ });
        expect((await section()).getByText("Copies a PV module's manufacturer, model, width and height onto this array layout. What the entry does not give is left empty.")).toBeInTheDocument();
        fireEvent.click(picker);
        fireEvent.click(await screen.findByRole('option', { name: 'Example Solar ES-440' }));
        await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('shape:al1', { manufacturer: 'Example Solar', model: 'ES-440', moduleWidthMm: 1134, moduleHeightMm: 1762, equipmentId: 'eq-1' }));
        expect(screen.queryByTestId('electrical-layout-too-many')).toBeNull();
    });

    it('names the entry and what differs from it to a reader, who is offered nothing', async () => {
        from('eq-1', { editable: false });
        expect(await screen.findByText('Values copied from Example Solar ES-440.')).toBeInTheDocument();
        expect(screen.getByText('1 value differs from the library entry.')).toBeInTheDocument();
        expect((await section()).queryByRole('button')).toBeNull();
        expect((await section()).queryByRole('combobox')).toBeNull();
    });

    it('says when the entry has left the library; the values stay', async () => {
        from('eq-gone');
        expect(await screen.findByText('The library entry these values came from has been removed. The values stay as they are.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Update from library' })).toBeNull();
        expect(screen.getByLabelText('Module width (mm)')).toHaveValue('1134');
    });
});

describe('the plan', () => {
    it.each([
        ['a scale', { scale: 20 }],
        ['an underlay', { underlays: 1 }],
        ['an array layout', { arrayLayouts: 1 }],
        ['a line being measured', { measureToolActive: true }],
    ])('is folded to its heading until the drawing has %s, and a press unfolds or folds it (#6737)', (_what, held) => {
        panel({ selection: null, selectedCount: 0 });
        const heading = () => within(screen.getByRole('region', { name: 'Plan' })).getByRole('button', { name: 'Plan' });
        expect(heading()).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByTestId('electrical-measure-tool')).toBeNull();
        fireEvent.click(heading());
        expect(screen.getByTestId('electrical-measure-tool')).toBeInTheDocument();
        cleanup();
        panel({ selection: null, selectedCount: 0, plan: plan(held) });
        expect(screen.getByTestId('electrical-measure-tool')).toBeInTheDocument();
        fireEvent.click(heading());
        expect(heading()).toHaveAttribute('aria-expanded', 'false');
    });

    it('places an array layout, and says when there is no scale', () => {
        const props = panel({ selection: null, selectedCount: 0 });
        fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
        fireEvent.click(within(screen.getByRole('region', { name: 'Plan' })).getByRole('button', { name: 'Array layout' }));
        expect(props.onPlaceArrayLayout).toHaveBeenCalled();
        expect(screen.getByText('No scale set: array layouts are drawn not to scale.')).toBeInTheDocument();
    });

    it('turns the measuring tool on and sets the scale from the measured line', () => {
        const props = panel({ selection: null, selectedCount: 0, plan: plan({ measureToolActive: true, measuredUnits: 250 }) });
        const tool = screen.getByTestId('electrical-measure-tool');
        expect(tool).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(tool);
        expect(props.plan.onMeasureTool).toHaveBeenCalled();
        const set = screen.getByTestId('electrical-apply-scale');
        expect(set).toBeDisabled();
        const length = screen.getByLabelText('Its real length (m)');
        fireEvent.change(length, { target: { value: '12,5' } });
        fireEvent.blur(length);
        fireEvent.click(set);
        expect(props.plan.onSetScaleFromLine).toHaveBeenCalledWith(12.5);
    });

    it('says when the length gives no scale', () => {
        panel({ selection: null, selectedCount: 0, plan: plan({ measuredUnits: 250, onSetScaleFromLine: jest.fn(() => false) }) });
        const length = screen.getByLabelText('Its real length (m)');
        fireEvent.change(length, { target: { value: '0.5' } });
        fireEvent.blur(length);
        fireEvent.click(screen.getByTestId('electrical-apply-scale'));
        expect(screen.getByRole('alert')).toHaveTextContent('That length gives a scale outside what a drawing takes.');
    });

    it('takes a typed scale within its bounds, and is read-only for a reader', () => {
        const props = panel({ selection: null, selectedCount: 0, plan: plan({ scale: 20 }) });
        const scale = screen.getByLabelText('Scale (canvas units per metre)');
        expect(scale).toHaveValue('20');
        fireEvent.change(scale, { target: { value: '0' } });
        fireEvent.blur(scale);
        expect(props.plan.onScaleChange).not.toHaveBeenCalled();
        fireEvent.change(scale, { target: { value: '40' } });
        fireEvent.blur(scale);
        expect(props.plan.onScaleChange).toHaveBeenCalledWith(40);
    });

    it('takes underlays where the canvas takes images, and locks or unlocks them all (A34i)', () => {
        const onAddUnderlay = jest.fn();
        const props = panel({ selection: null, selectedCount: 0, plan: plan({ onAddUnderlay, underlays: 2 }) });
        const chosen = [new File(['x'], 'roof.jpg', { type: 'image/jpeg' })];
        const dialog = jest.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
        fireEvent.click(screen.getByRole('button', { name: 'Add underlay' }));
        expect(dialog).toHaveBeenCalledTimes(1);
        dialog.mockRestore();
        const input = screen.getByTestId('electrical-underlay-input');
        expect(input).toHaveAttribute('accept', 'image/png,image/jpeg,image/gif,image/webp');
        fireEvent.change(input, { target: { files: chosen } });
        expect(onAddUnderlay).toHaveBeenCalledWith(chosen);
        fireEvent.click(screen.getByRole('button', { name: 'Unlock 2 underlays' }));
        expect(props.plan.onLockUnderlays).toHaveBeenCalledWith(false);
    });

    it('offers no underlay where the canvas takes no images, and locks the one it has', () => {
        const props = panel({ selection: null, selectedCount: 0, plan: plan({ underlays: 1, underlaysLocked: false }) });
        expect(screen.queryByTestId('electrical-add-underlay')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Lock 1 underlay' }));
        expect(props.plan.onLockUnderlays).toHaveBeenCalledWith(true);
    });

    it('offers nothing to change to a reader', () => {
        panel({ editable: false, selection: null, selectedCount: 0, plan: plan({ scale: 20, underlays: 1, onAddUnderlay: jest.fn() }) });
        const region = screen.getByRole('region', { name: 'Plan' });
        // The heading alone, which folds the section.
        expect(within(region).getAllByRole('button').map((b) => b.textContent)).toEqual(['Plan']);
        expect(within(region).getByLabelText('Scale (canvas units per metre)')).toBeDisabled();
    });
});
