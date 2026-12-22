/**
 * An electrical design's side panel over plain values (Islestone module A34e):
 * what the rendered suites of the panel, its array layout, checks and tables
 * hand it, with every callback a mock. The test file mocks next-intl
 * (`pm-intl-mock.ts`) and `next/navigation`.
 */
import { ElectricalPanel, type ElectricalPanelProps } from '@/components/pm/canvas/electrical/ElectricalPanel';

import { renderTimeline } from './pm-timeline-harness';

export function planProps(over: Partial<ElectricalPanelProps['plan']> = {}): ElectricalPanelProps['plan'] {
    return {
        scale: undefined,
        onScaleChange: jest.fn(),
        measureToolActive: false,
        onMeasureTool: jest.fn(),
        measuredUnits: null,
        onSetScaleFromLine: jest.fn(() => true),
        onCancelMeasure: jest.fn(),
        ...over,
    };
}

/** Render the panel; answers the props it was given. */
export function renderElectricalPanel(over: Partial<ElectricalPanelProps> = {}): ElectricalPanelProps {
    const props: ElectricalPanelProps = {
        editable: true,
        selection: null,
        selectedCount: 0,
        conductorToolActive: false,
        onPlace: jest.fn(),
        onConductorTool: jest.fn(),
        onChange: jest.fn(),
        onTurn: jest.fn(),
        checks: null,
        designBasis: {},
        onDesignBasisChange: jest.fn(),
        onShowShapes: jest.fn(),
        onPlaceTitleBlock: jest.fn(),
        tables: null,
        billSettings: {},
        onMarginChange: jest.fn(),
        recordExport: jest.fn(async () => ({ filename: 'roof-pv.csv' })),
        onPlaceArrayLayout: jest.fn(),
        layout: { onChange: jest.fn(() => true), onAssign: jest.fn(() => true), onApplyFacing: jest.fn(() => 1) },
        layoutStrings: [],
        plan: planProps(),
        lineStyle: { value: 'singleLine', changeable: true, onChange: jest.fn() },
        ...over,
    };
    renderTimeline(<ElectricalPanel {...props} />);
    return props;
}
