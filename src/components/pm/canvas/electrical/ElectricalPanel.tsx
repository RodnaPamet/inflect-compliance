'use client';

/**
 * An electrical design canvas's side panel (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/ElectricalPanel.tsx`, sub-phase 4.6a, same
 * licensor; its owner decisions 401, 403, 411 and 413; its `docs/electrical.md`,
 * "The palette and the inspector"), beside the canvas and never over it
 * (tldraw's watermark, bottom right of the canvas, stays clear):
 *
 *   - The palette: the symbols by where they sit in a system, each placed at
 *     the middle of the view, and the conductor tool. Offered only while the
 *     person may edit the canvas.
 *   - The inspector: the one selected symbol's or conductor's designation and
 *     typed values, each with its unit and bounds, as the spec says
 *     (`src/lib/pm/electrical/spec.ts`). Values are on the shape (decision 413)
 *     and none is required to draw; a value one of 4.6c's checks reads is
 *     marked "Needed for checks", and how many such values are missing is
 *     said above the fields (the field-set style, never a refusal). Read
 *     only for a reader. A value is kept only when it is within its bounds;
 *     an emptied field takes the value off the shape.
 *   - "Title block" in the palette (one a drawing; the button selects the one
 *     there) and its own fields in the inspector; the Tables view
 *     (`ElectricalTables.tsx`).
 *   - The Line style section (`LineStyleSection.tsx`) and the Plan section
 *     (`PlanSection.tsx`) above the palette, and the selected array layout's
 *     inspector (`ArrayLayoutSection.tsx`).
 *
 * No tldraw here: `ElectricalDesign.tsx` hands the selection in and takes the
 * changes out. SI units (decision 403). A symbol's work item (`LinkedItem.tsx`)
 * and the items made from the tables are offered as the canvas's own affordances
 * say (decision 409).
 */
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { CanvasItemRow } from '@/lib/pm/canvas/work-items';
import type { ArrayLayoutShapeProps } from '@/lib/pm/electrical/array-layout-spec';
import type { ElectricalChecksReport } from '@/lib/pm/electrical/checks/run';
import { libraryFieldsOf } from '@/lib/pm/electrical/equipment';
import {
    CONDUCTOR_FIELDS,
    CONDUCTOR_FIELDS_FOR_CHECKS,
    CONDUCTOR_ROUTES,
    ELECTRICAL_FIELDS,
    ELECTRICAL_SYMBOL_GROUPS,
    ELECTRICAL_SYMBOL_IDS,
    ELECTRICAL_SYMBOLS,
    ELECTRICAL_TEXT_MAX,
    equipmentKindsFor,
    symbolFields,
    type BillOfMaterialsSettings,
    type DesignBasis,
    type DesignBasisFieldName,
    TERMINAL_SYSTEMS,
    TITLE_BLOCK_FIELDS,
    type TitleBlockShapeProps,
    type ConductorShapeProps,
    type ElectricalFieldSpec,
    type ElectricalShapeProps,
    type ElectricalSymbolId,
} from '@/lib/pm/electrical/spec';
import type { ElectricalTables as Tables } from '@/lib/pm/electrical/tables';
import { Heading } from '@inflect/ui/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';

import { ArrayLayoutSection, type ArrayLayoutSectionProps, type LayoutStringChoice } from './ArrayLayoutSection';
import { ElectricalChecks } from './ElectricalChecks';
import { EnumValue, NumberValue, TextValue } from './ElectricalFields';
import { ElectricalTables, type ElectricalTablesProps } from './ElectricalTables';
import { EquipmentSection } from './EquipmentSection';
import { LinkedItemSection } from './LinkedItem';
import { LineStyleSection, type LineStyleSectionProps } from './LineStyleSection';
import { PlanSection, type PlanSectionProps } from './PlanSection';
import { ElectricalSymbolIcon } from './symbols';

/** The one selected electrical shape, as the inspector reads it. */
export type ElectricalSelection =
    | { kind: 'symbol'; id: string; props: ElectricalShapeProps }
    | { kind: 'conductor'; id: string; props: ConductorShapeProps }
    | { kind: 'titleBlock'; id: string; props: TitleBlockShapeProps }
    | { kind: 'arrayLayout'; id: string; props: ArrayLayoutShapeProps };

/** A change to a selected shape's props: a value set, or (`undefined`) taken off. */
export type ElectricalPropsChange = Record<string, string | number | undefined>;

/** Linking a symbol to a work item, and making items from symbols and table rows (decision 409). */
export interface ElectricalItemsOffer {
    mayLink: boolean;
    mayCreate: boolean;
    /** How many more work items the canvas takes. */
    room: number;
    onLink: (shapeId: string) => void;
    onUnlink: (shapeId: string) => void;
    /** Make an item from this symbol. */
    onCreateFrom: (shapeId: string) => void;
    /** Make items from these rows of the tables. */
    onCreate: (rows: CanvasItemRow[]) => void;
}

export interface ElectricalPanelProps {
    pageId: string;
    /** May the person change the canvas now (its binding is editing)? */
    editable: boolean;
    selection: ElectricalSelection | null;
    /** How many shapes are selected (the inspector reads one). */
    selectedCount: number;
    conductorToolActive: boolean;
    onPlace: (symbol: ElectricalSymbolId) => void;
    onConductorTool: () => void;
    onChange: (id: string, change: ElectricalPropsChange) => void;
    onTurn: (id: string) => void;
    /** The checks over the drawing, computed by the editor; `null` before the first run. */
    checks: ElectricalChecksReport | null;
    /** The drawing's design basis, from its document record. */
    designBasis: DesignBasis;
    onDesignBasisChange: (name: DesignBasisFieldName, value: number | undefined) => void;
    /** Select and show these shapes on the canvas (a check's "Show on the canvas"). */
    onShowShapes: (ids: string[]) => void;
    /** Place the drawing's title block, or select the one it has. */
    onPlaceTitleBlock: () => void;
    /** The string table, the bill of materials and the title block, computed by the editor. */
    tables: Tables | null;
    billSettings: BillOfMaterialsSettings;
    onMarginChange: (value: number | undefined) => void;
    recordExport: ElectricalTablesProps['recordExport'];
    /** Work items from the drawing (decision 409), as the canvas's affordances offer them. */
    items: ElectricalItemsOffer;
    /** Place an array layout at the middle of the view. */
    onPlaceArrayLayout: () => void;
    /** The selected array layout's changes. */
    layout: {
        onChange: (id: string, change: Parameters<ArrayLayoutSectionProps['onChange']>[0]) => boolean;
        onAssign: (id: string, indexes: number[], stringId: string | null) => boolean;
        onApplyFacing: (id: string) => number;
    };
    /** The drawing's PV strings and arrays an array layout's modules may belong to. */
    layoutStrings: readonly LayoutStringChoice[];
    /** The drawing's scale. */
    plan: Omit<PlanSectionProps, 'editable' | 'onPlaceArrayLayout'>;
    /** The drawing's line style (decision 404). */
    lineStyle: Omit<LineStyleSectionProps, 'editable'>;
}

type PanelView = 'symbols' | 'checks' | 'tables';

export function ElectricalPanel(props: ElectricalPanelProps) {
    const tPanel = useTranslations('modules.pm.electrical.panel');
    const [view, setView] = useState<PanelView>('symbols');
    const warnings = props.checks?.counts.warning ?? 0;
    return (
        <aside aria-label={tPanel('label')} className="flex w-72 shrink-0 flex-col border-l border-border-subtle" data-testid="electrical-panel">
            <div className="shrink-0 border-b border-border-subtle p-2">
                <ToggleGroup
                    ariaLabel={tPanel('view')}
                    size="sm"
                    options={[
                        { value: 'symbols', label: tPanel('viewSymbols') },
                        { value: 'checks', label: tPanel('viewChecks'), badge: warnings > 0 ? <span className="rounded bg-bg-warning px-1 text-xs text-content-warning" data-testid="electrical-checks-badge">{warnings}</span> : undefined },
                        { value: 'tables', label: tPanel('viewTables') },
                    ]}
                    selected={view}
                    selectAction={(v) => setView(v as PanelView)}
                />
            </div>
            {view === 'symbols' ? (
                <>
                    {/* The values of what is selected scroll on their own, so they show without scrolling past every symbol. */}
                    <div className="min-h-0 flex-1 overflow-y-auto">
                        <LineStyleSection {...props.lineStyle} editable={props.editable} />
                        <PlanSection {...props.plan} editable={props.editable} onPlaceArrayLayout={props.onPlaceArrayLayout} />
                        {props.editable && (
                            <ElectricalPalette
                                onPlace={props.onPlace}
                                onConductorTool={props.onConductorTool}
                                conductorToolActive={props.conductorToolActive}
                                onPlaceTitleBlock={props.onPlaceTitleBlock}
                            />
                        )}
                    </div>
                    <ElectricalInspector
                        selection={props.selection}
                        selectedCount={props.selectedCount}
                        editable={props.editable}
                        onChange={props.onChange}
                        onTurn={props.onTurn}
                        layout={props.layout}
                        layoutStrings={props.layoutStrings}
                        items={props.items}
                    />
                </>
            ) : (
                <div className="min-h-0 flex-1 overflow-y-auto">
                    {view === 'tables' ? (
                        <ElectricalTables
                            pageId={props.pageId}
                            tables={props.tables}
                            billSettings={props.billSettings}
                            editable={props.editable}
                            recordExport={props.recordExport}
                            mayCreate={props.items.mayCreate}
                            room={props.items.room}
                            onCreate={props.items.onCreate}
                            onMarginChange={props.onMarginChange}
                            onShow={props.onShowShapes}
                        />
                    ) : (
                        <ElectricalChecks
                            report={props.checks}
                            basis={props.designBasis}
                            editable={props.editable}
                            onBasisChange={props.onDesignBasisChange}
                            onShow={props.onShowShapes}
                        />
                    )}
                </div>
            )}
        </aside>
    );
}

function ElectricalPalette({ onPlace, onConductorTool, conductorToolActive, onPlaceTitleBlock }: Pick<ElectricalPanelProps, 'onPlace' | 'onConductorTool' | 'conductorToolActive' | 'onPlaceTitleBlock'>) {
    const tPalette = useTranslations('modules.pm.electrical.panel');
    const tSymbols = useTranslations('modules.pm.electrical.symbols');
    const tGroups = useTranslations('modules.pm.electrical.groups');
    const headingId = useId();
    return (
        <section aria-labelledby={headingId} className="space-y-tight border-b border-border-subtle p-3" data-testid="electrical-palette">
            <Heading level={3} id={headingId}>
                {tPalette('paletteHeading')}
            </Heading>
            <Button
                variant={conductorToolActive ? 'secondary' : 'ghost'}
                size="sm"
                text={tPalette('conductorTool')}
                aria-pressed={conductorToolActive}
                onClick={onConductorTool}
                data-testid="electrical-conductor-tool"
            />
            <p className="text-xs text-content-muted">{tPalette('conductorHint')}</p>
            <Button variant="secondary" size="sm" text={tPalette('titleBlock')} onClick={onPlaceTitleBlock} data-testid="electrical-place-title-block" />
            {ELECTRICAL_SYMBOL_GROUPS.map((group) => {
                const symbols = ELECTRICAL_SYMBOL_IDS.filter((id) => ELECTRICAL_SYMBOLS[id].group === group);
                if (symbols.length === 0) return null;
                return (
                    <div key={group} className="space-y-1" role="group" aria-label={tGroups(group)}>
                        <p className="text-xs font-medium text-content-muted">{tGroups(group)}</p>
                        <ul className="grid grid-cols-2 gap-1">
                            {symbols.map((symbol) => (
                                <li key={symbol}>
                                    <button
                                        type="button"
                                        className="flex w-full items-center gap-1.5 rounded-md border border-border-subtle px-1.5 py-1 text-left text-xs text-content-default hover:bg-bg-muted focus-visible:outline focus-visible:outline-2"
                                        onClick={() => onPlace(symbol)}
                                        data-testid={`electrical-place-${symbol}`}
                                    >
                                        <ElectricalSymbolIcon symbol={symbol} />
                                        <span className="min-w-0">{tSymbols(symbol)}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                );
            })}
        </section>
    );
}

function ElectricalInspector({
    selection,
    selectedCount,
    editable,
    onChange,
    onTurn,
    layout,
    layoutStrings,
    items,
}: Pick<ElectricalPanelProps, 'selection' | 'selectedCount' | 'editable' | 'onChange' | 'onTurn' | 'layout' | 'layoutStrings' | 'items'>) {
    const tInspector = useTranslations('modules.pm.electrical.inspector');
    const tSymbolName = useTranslations('modules.pm.electrical.symbols');
    const headingId = useId();
    const fields = useMemo(() => {
        if (!selection || selection.kind === 'titleBlock' || selection.kind === 'arrayLayout') return [];
        if (selection.kind === 'symbol') return symbolFields(selection.props.symbol).map((f) => ({ name: f.name as string, spec: ELECTRICAL_FIELDS[f.name] as ElectricalFieldSpec, needed: f.neededForChecks === true }));
        return Object.entries(CONDUCTOR_FIELDS).map(([name, spec]) => ({ name, spec: spec as ElectricalFieldSpec, needed: CONDUCTOR_FIELDS_FOR_CHECKS.has(name as keyof typeof CONDUCTOR_FIELDS) }));
    }, [selection]);
    const values = (selection?.props ?? {}) as Record<string, unknown>;
    const missing = fields.filter((f) => f.needed && values[f.name] === undefined).length;

    return (
        <section
            aria-labelledby={headingId}
            className={cn('space-y-default overflow-y-auto p-3', selection ? 'min-h-0 flex-1 border-t border-border-subtle' : 'shrink-0')}
            data-testid="electrical-inspector"
        >
            <Heading level={3} id={headingId}>
                {selection
                    ? selection.kind === 'symbol'
                        ? tSymbolName(selection.props.symbol)
                        : selection.kind === 'titleBlock'
                          ? tInspector('titleBlock')
                          : selection.kind === 'arrayLayout'
                            ? tInspector('arrayLayout')
                            : tInspector('conductor')
                    : tInspector('heading')}
            </Heading>
            {!selection ? (
                <p className="text-xs text-content-muted">{selectedCount > 1 ? tInspector('selectOne') : tInspector('nothingSelected')}</p>
            ) : selection.kind === 'titleBlock' ? (
                <TitleBlockFields id={selection.id} props={selection.props} editable={editable} onChange={(change) => onChange(selection.id, change)} />
            ) : selection.kind === 'arrayLayout' ? (
                <ArrayLayoutSection
                    id={selection.id}
                    props={selection.props}
                    editable={editable}
                    strings={layoutStrings}
                    onChange={(change) => layout.onChange(selection.id, change)}
                    onAssign={(indexes, stringId) => layout.onAssign(selection.id, indexes, stringId)}
                    onApplyFacing={() => layout.onApplyFacing(selection.id)}
                />
            ) : (
                <div className="space-y-default" key={selection.id} data-testid="electrical-inspector-fields" data-shape-id={selection.id}>
                    {missing > 0 && (
                        <p role="status" className="text-xs text-content-muted" data-testid="electrical-missing">
                            {tInspector('missingForChecks', { count: missing })}
                        </p>
                    )}
                    <TextValue
                        id={`${selection.id}-designation`}
                        label={tInspector('designation')}
                        description={tInspector('designationHint')}
                        value={typeof values.designation === 'string' ? values.designation : ''}
                        max={ELECTRICAL_TEXT_MAX}
                        editable={editable}
                        onCommit={(value) => onChange(selection.id, { designation: value ?? '' })}
                    />
                    {selection.kind === 'symbol' && editable && (
                        <Button variant="secondary" size="sm" text={tInspector('turn')} onClick={() => onTurn(selection.id)} data-testid="electrical-turn" />
                    )}
                    {selection.kind === 'symbol' && (
                        <LinkedItemSection
                            workItemId={selection.props.workItemId}
                            editable={editable}
                            mayLink={items.mayLink}
                            mayCreate={items.mayCreate}
                            room={items.room}
                            onLink={() => items.onLink(selection.id)}
                            onUnlink={() => items.onUnlink(selection.id)}
                            onCreate={() => items.onCreateFrom(selection.id)}
                        />
                    )}
                    {selection.kind === 'symbol' && (
                        <EquipmentSection
                            shapeId={selection.id}
                            kinds={equipmentKindsFor(selection.props.symbol)}
                            fields={libraryFieldsOf(selection.props.symbol)}
                            props={selection.props}
                            editable={editable}
                            onChange={(change) => onChange(selection.id, change)}
                        />
                    )}
                    {selection.kind === 'conductor' && (
                        <>
                            <EnumValue
                                id={`${selection.id}-route`}
                                field="route"
                                label={tInspector('route')}
                                options={CONDUCTOR_ROUTES}
                                value={selection.props.route}
                                editable={editable}
                                clearable={false}
                                onCommit={(value) => value && onChange(selection.id, { route: value })}
                            />
                            <EnumValue
                                id={`${selection.id}-system`}
                                field="system"
                                label={tInspector('system')}
                                options={TERMINAL_SYSTEMS}
                                value={selection.props.system}
                                editable={editable}
                                clearable={false}
                                onCommit={(value) => value && onChange(selection.id, { system: value })}
                            />
                        </>
                    )}
                    {fields.map((f) => (
                        <FieldValue key={f.name} shapeId={selection.id} name={f.name} spec={f.spec} needed={f.needed} value={values[f.name]} editable={editable} onCommit={(value) => onChange(selection.id, { [f.name]: value })} />
                    ))}
                </div>
            )}
        </section>
    );
}

/** The title block's fields: four texts and a date, each kept as typed (an emptied field is blank, never absent). */
function TitleBlockFields({ id, props, editable, onChange }: { id: string; props: TitleBlockShapeProps; editable: boolean; onChange: (change: ElectricalPropsChange) => void }) {
    const tBlock = useTranslations('modules.pm.electrical.titleBlock');
    return (
        <div className="space-y-default" key={id} data-testid="electrical-title-block-fields" data-shape-id={id}>
            <p className="text-xs text-content-muted">{tBlock('hint')}</p>
            {TITLE_BLOCK_FIELDS.filter((f) => f !== 'date').map((field) => (
                <TextValue
                    key={field}
                    id={`${id}-${field}`}
                    label={tBlock(field)}
                    value={props[field]}
                    max={ELECTRICAL_TEXT_MAX}
                    editable={editable}
                    onCommit={(value) => onChange({ [field]: value ?? '' })}
                />
            ))}
            <FormField label={tBlock('date')}>
                <DatePicker
                    id={`${id}-date`}
                    value={parseYMD(props.date || null)}
                    onChange={(d) => onChange({ date: toYMD(d) ?? '' })}
                    disabled={!editable}
                    clearable
                />
            </FormField>
        </div>
    );
}

function FieldValue({
    shapeId,
    name,
    spec,
    needed,
    value,
    editable,
    onCommit,
}: {
    shapeId: string;
    name: string;
    spec: ElectricalFieldSpec;
    needed: boolean;
    value: unknown;
    editable: boolean;
    onCommit: (value: string | number | undefined) => void;
}) {
    const tFields = useTranslations('modules.pm.electrical.fields');
    const tField = useTranslations('modules.pm.electrical.inspector');
    const id = `${shapeId}-${name}`;
    const label = tFields(name);
    const description = needed ? tField('neededForChecks') : undefined;
    if (spec.kind === 'enum') {
        return (
            <EnumValue
                id={id}
                field={name}
                label={label}
                description={description}
                options={spec.options}
                value={typeof value === 'string' ? value : null}
                editable={editable}
                clearable
                onCommit={onCommit}
            />
        );
    }
    if (spec.kind === 'text') {
        return <TextValue id={id} label={label} description={description} value={typeof value === 'string' ? value : ''} max={spec.max} editable={editable} onCommit={onCommit} />;
    }
    return <NumberValue id={id} label={label} description={description} spec={spec} value={typeof value === 'number' ? value : undefined} editable={editable} onCommit={onCommit} />;
}
