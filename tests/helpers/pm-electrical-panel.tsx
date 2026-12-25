/**
 * An electrical design's side panel over plain values (Islestone module A34e):
 * what the rendered suites of the panel, its array layout, checks and tables
 * hand it, with every callback a mock. The test file mocks next-intl
 * (`pm-intl-mock.ts`) and `next/navigation`.
 */
import { CanvasItemsProvider } from '@/components/pm/canvas/CanvasItems';
import { ElectricalPanel, type ElectricalPanelProps } from '@/components/pm/canvas/electrical/ElectricalPanel';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

import { renderTimeline } from './pm-timeline-harness';

const TENANT = {
    userId: 'u-ana',
    tenantId: 't-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: 'ADMIN',
    membershipRole: 'ADMIN',
    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
    appPermissions: getPermissionsForRole('ADMIN'),
    modules: { processCanvas: false, pm: true },
} satisfies React.ComponentProps<typeof TenantProvider>['value'];

export function planProps(over: Partial<ElectricalPanelProps['plan']> = {}): ElectricalPanelProps['plan'] {
    return {
        scale: undefined,
        onScaleChange: jest.fn(),
        measureToolActive: false,
        onMeasureTool: jest.fn(),
        measuredUnits: null,
        onSetScaleFromLine: jest.fn(() => true),
        onCancelMeasure: jest.fn(),
        underlays: 0,
        underlaysLocked: true,
        onLockUnderlays: jest.fn(),
        onAddUnderlay: null,
        arrayLayouts: 0,
        ...over,
    };
}

/** Render the panel; answers the props it was given. `itemIds` are the work items its symbols are linked to. */
export function renderElectricalPanel(over: Partial<ElectricalPanelProps> = {}, itemIds: readonly string[] = []): ElectricalPanelProps {
    const props: ElectricalPanelProps = {
        pageId: 'cv-1',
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
        items: { mayLink: false, mayCreate: false, room: 500, onLink: jest.fn(), onUnlink: jest.fn(), onCreateFrom: jest.fn(), onCreate: jest.fn() },
        ...over,
    };
    renderInElectricalWorkspace(
        <CanvasItemsProvider ids={itemIds}>
            <ElectricalPanel {...props} />
        </CanvasItemsProvider>,
    );
    return props;
}

/** One part of the panel, in the same workspace. */
export function renderInElectricalWorkspace(ui: React.ReactNode): void {
    renderTimeline(<TenantProvider value={TENANT}>{ui}</TenantProvider>);
}
