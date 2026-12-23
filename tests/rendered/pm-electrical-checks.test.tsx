/**
 * An electrical design's checks in its side panel (Islestone module A34e;
 * Islestone's `tests/rendered/electrical-checks.test.tsx`, sub-phases 4.6c and
 * 4.6h, same licensor; its owner decisions 406 and 407): the fixed notice heads
 * them, each result is worded "Warning", "Not checked" or "Within limits" (never
 * by colour alone) with its inputs, figures, limits, what it lacks and the
 * standard it follows; "Show on the canvas" names the shapes; the design basis is
 * typed within its bounds and read-only for a reader; the panel's view switch
 * counts the warnings.
 */
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());

import { fireEvent, screen, within } from '@testing-library/react';

import { ElectricalChecks, type ElectricalChecksProps } from '@/components/pm/canvas/electrical/ElectricalChecks';
import { runElectricalChecks } from '@/lib/pm/electrical/checks/run';
import { BASIS, drawing, INVERTER, MODULE } from '../helpers/pm-electrical-drawing';
import { renderElectricalPanel } from '../helpers/pm-electrical-panel';
import { renderTimeline } from '../helpers/pm-timeline-harness';

const NOTICE =
    "These checks are arithmetic on the values in this drawing, to help you spot common mistakes. They are not a design verification and do not show compliance with any standard or with your network operator's requirements. A qualified designer must check the design before it is built.";

/** A string too long for its inverter, on a conductor whose cable is not described. */
const report = runElectricalChecks(
    drawing()
        .symbol('shape:pv', 'pv-string', { ...MODULE, modulesInSeries: 15 })
        .symbol('shape:inv', 'inverter', INVERTER)
        .wire('shape:w', ['shape:pv', 'dc'], ['shape:inv', 'mppt-1'], 'DC')
        .build(),
    BASIS,
);

function checks(overrides: Partial<ElectricalChecksProps> = {}) {
    const props: ElectricalChecksProps = { report, basis: BASIS, editable: true, onBasisChange: jest.fn(), onShow: jest.fn(), ...overrides };
    renderTimeline(<ElectricalChecks {...props} />);
    return props;
}

describe('the electrical checks', () => {
    it('heads the checks with the fixed notice, and counts the results', () => {
        checks();
        expect(screen.getByText(NOTICE)).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent(`${report.counts.warning} warnings, ${report.counts.notChecked} not checked, ${report.counts.withinLimits} within limits`);
    });

    it('words each result, with what it is about, its figures, its limit and the standard it follows', () => {
        checks();
        const warnings = screen.getByRole('region', { name: 'Warnings' });
        const item = within(warnings)
            .getAllByRole('listitem')
            .find((li) => within(li).queryByText("String voltage against the inverter's maximum"))!;
        expect(within(item).getByText('Warning')).toBeInTheDocument();
        expect(within(item).getByText('About: PV (PV string), INV (Inverter)')).toBeInTheDocument();
        expect(within(item).getByText('Highest string voltage (Voc,max)')).toBeInTheDocument();
        expect(within(item).getByText('609.39 V')).toBeInTheDocument();
        expect(within(item).getByText('Rule after IEC 62548-1:2023+AMD1:2025')).toBeInTheDocument();
        expect(within(item).getByText(/^Voc,max = Ns/)).toBeInTheDocument();
    });

    it('names what a check that could not run lacks', () => {
        checks();
        const notChecked = screen.getByRole('region', { name: 'Not checked' });
        expect(within(notChecked).getByText('Needs: Cross-section, Length, Conductor material')).toBeInTheDocument();
    });

    it('shows a result on the canvas by its shapes', () => {
        const props = checks();
        fireEvent.click(screen.getByRole('button', { name: "Show on the canvas: String voltage against the inverter's maximum" }));
        expect(props.onShow).toHaveBeenCalledWith(['shape:pv', 'shape:inv']);
    });

    it('takes a design basis value within its bounds and refuses one outside', () => {
        const props = checks();
        const field = screen.getByLabelText('Lowest design temperature (°C)');
        expect(field).toHaveValue('-10');
        fireEvent.change(field, { target: { value: '-61' } });
        fireEvent.blur(field);
        expect(props.onBasisChange).not.toHaveBeenCalled();
        fireEvent.change(field, { target: { value: '-15,5' } });
        fireEvent.blur(field);
        expect(props.onBasisChange).toHaveBeenCalledWith('minDesignTempC', -15.5);
        fireEvent.change(screen.getByLabelText('Voltage drop limit, AC (%)'), { target: { value: '' } });
        fireEvent.blur(screen.getByLabelText('Voltage drop limit, AC (%)'));
        expect(props.onBasisChange).toHaveBeenCalledWith('voltageDropLimitAcPct', undefined);
    });

    it("does not let a reader change the design basis", () => {
        checks({ editable: false });
        expect(screen.getByLabelText('Lowest design temperature (°C)')).toBeDisabled();
    });

    it('says there is nothing to check on an empty drawing', () => {
        checks({ report: runElectricalChecks({ shapes: [], bindings: [] }) });
        expect(screen.getByText('Nothing to check yet: place symbols and join them with conductors.')).toBeInTheDocument();
        expect(screen.getByText(NOTICE)).toBeInTheDocument();
    });
});

describe("the panel's view switch", () => {
    it('shows the symbols first and the checks on request, counting the warnings', () => {
        renderElectricalPanel({ checks: report, designBasis: BASIS });
        expect(screen.getByRole('region', { name: 'Symbols' })).toBeInTheDocument();
        expect(screen.queryByText(NOTICE)).toBeNull();
        const toChecks = screen.getByRole('radio', { name: /Checks/ });
        expect(toChecks).toHaveTextContent(String(report.counts.warning));
        fireEvent.click(toChecks);
        expect(screen.getByText(NOTICE)).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Symbols' })).toBeNull();
    });
});

describe('the core checks (4.6h)', () => {
    it('words a reversed polarity with the cores it joins, the terminal named by its core', () => {
        const multi = runElectricalChecks({
            ...drawing()
                .symbol('shape:pv', 'pv-string', MODULE)
                .symbol('shape:inv', 'inverter', INVERTER)
                .wire('shape:w', ['shape:pv', 'dc.plus'], ['shape:inv', 'mppt-1.minus'], 'DC')
                .build(),
            lineStyle: 'multiLine',
        });
        checks({ report: multi });
        const item = within(screen.getByRole('region', { name: 'Warnings' }))
            .getAllByRole('listitem')
            .find((li) => within(li).queryByText('Polarity reversed'))!;
        expect(within(item).getByText('This conductor joins a + terminal to a − terminal.')).toBeInTheDocument();
        expect(within(item).getByText('Terminal at the first end')).toBeInTheDocument();
        expect(within(item).getByText('dc +')).toBeInTheDocument();
        expect(within(item).getByText('mppt-1 −')).toBeInTheDocument();
        expect(within(item).getByText('From the drawing\'s connections')).toBeInTheDocument();
        // A core left free names its core.
        expect(within(item).getByText('Terminal mppt-1 −')).toBeInTheDocument();
        expect(screen.getAllByText('Terminal dc −')).toHaveLength(1);
        expect(screen.getAllByText('Terminal ac L')).toHaveLength(1);
    });
});
