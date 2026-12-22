'use client';

/**
 * An electrical design canvas's tables (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/ElectricalTables.tsx`, sub-phase 4.6d, same
 * licensor; its owner decision 408; its `docs/electrical.md`, "Tables,
 * export and print"), the side panel's third view, beside the canvas:
 *
 *   - the string table: each string's inputs, modules, highest open-circuit
 *     voltage, working voltage range, short-circuit current, fuses and
 *     cables, and "Show on the canvas";
 *   - the bill of materials: each line's quantity, item and description,
 *     the conductor margin the person sets (the drawing's, on its document
 *     record) and what a line could not count;
 *   - "Download CSV" for each, made here in the browser from the same rows by
 *     the Platform's writer (every text cell neutralised against formula
 *     injection). It is recorded before it is made, as the drawing's own export
 *     is (`recordCanvasExport`); Islestone records none;
 *   - "Create work items" from the ticked strings and lines (decision 409),
 *     where the person may make items on this canvas: a string already linked
 *     to an item shows its key and has no box;
 *   - the print view, which holds both beside the drawing (A34g), and the
 *     documentation pack's (A34h), with the pack as a PDF (A34j).
 *
 * The rows come from `src/lib/pm/electrical/tables.ts`, computed by the editor
 * on every change and never stored. No tldraw here.
 */
import { useLocale, useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/components/ui/hooks';
import { ShadedRow } from '@/components/ui/shaded-row';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import type { CanvasItemRow } from '@/lib/pm/canvas/work-items';
import { BILL_OF_MATERIALS_FIELDS, type BillOfMaterialsSettings } from '@/lib/pm/electrical/spec';
import { billOfMaterialsExport, electricalTableLines, stringTableExport, type ElectricalExportTable, type ElectricalTables as Tables } from '@/lib/pm/electrical/tables';
import { downloadDataUrl } from '@/lib/processes/canvas-export-shared';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useCanvasItemRefs } from '../CanvasItems';
import { NumberValue } from './ElectricalFields';
import { ElectricalPackPanel } from './ElectricalPackPanel';
import { billOfMaterialsWords, lineItemTitle, stringItemTitle, stringTableWords, tableLanguage, type ElectricalTranslator } from './table-words';

/** Which table a CSV holds. */
export type ElectricalTableName = 'stringTable' | 'billOfMaterials';

export interface ElectricalTablesProps {
    /** The canvas, for the address of its print view. */
    pageId: string;
    tables: Tables | null;
    billSettings: BillOfMaterialsSettings;
    /** May the person change the canvas now? */
    editable: boolean;
    /** Record that a table is about to be made a file of; answers the canvas's file name (`<title>.csv`). */
    recordExport: (table: ElectricalTableName) => Promise<{ filename: string }>;
    /** May the person make work items on this canvas? */
    mayCreate: boolean;
    /** How many more work items the canvas takes. */
    room: number;
    onCreate: (rows: CanvasItemRow[]) => void;
    onMarginChange: (value: number | undefined) => void;
    onShow: (shapeIds: string[]) => void;
}

/** The canvas's file name with the table's, in the reader's language, so its two files do not share one. */
function tableFilename(filename: string, table: string): string {
    const name = table.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
    return filename.replace(/\.csv$/, `-${name}.csv`);
}

export function ElectricalTables({ pageId, tables, billSettings, editable, recordExport, mayCreate, room, onCreate, onMarginChange, onShow }: ElectricalTablesProps) {
    const tTables = useTranslations('modules.pm.electrical.tables');
    const t = useTranslations('modules.pm.electrical') as unknown as ElectricalTranslator;
    const tTools = useTranslations('modules.pm.pages.canvas.tools');
    const locale = useLocale();
    const toast = useToast();
    const tPrint = useTranslations('modules.pm.pages.print');
    const tenantHref = useTenantHref();
    const stringsId = useId();
    const billId = useId();
    const strings = useMemo(() => tables?.stringTable ?? [], [tables]);
    const lines = useMemo(() => tables?.billOfMaterials.lines ?? [], [tables]);
    const language = useMemo(() => tableLanguage(t, locale), [t, locale]);
    const sWords = useMemo(() => stringTableWords(language), [language]);
    const bWords = useMemo(() => billOfMaterialsWords(language), [language]);
    const refs = useCanvasItemRefs();
    const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
    const creating = mayCreate && editable;
    const tick = (key: string) => ({
        checked: chosen.has(key),
        onCheckedChange: (on: boolean | 'indeterminate') => setChosen((prev) => new Set(on === true ? [...prev, key] : [...prev].filter((k) => k !== key))),
    });
    // What is ticked and still on the drawing: a string not yet linked, or a line.
    const rows: CanvasItemRow[] = [
        ...strings.filter((r) => !r.workItemId && chosen.has(r.id)).map((r) => ({ shapeId: r.id, title: stringItemTitle(t, r) })),
        ...lines.filter((l) => chosen.has(l.key)).map((l) => ({ line: l.key, title: lineItemTitle(language, l) })),
    ];
    const download = async (table: ElectricalTableName, heading: string, made: ElectricalExportTable) => {
        try {
            const { filename } = await recordExport(table);
            downloadDataUrl(`data:text/csv;charset=utf-8,${encodeURIComponent(csvForLocale(toCsv(electricalTableLines(made)), locale))}`, tableFilename(filename, heading));
        } catch {
            toast.error(tTools('exportFailed'));
        }
    };
    if (!tables) return <p className="p-3 text-xs text-content-muted">{tTables('loading')}</p>;
    return (
        <div className="space-y-default p-3" data-testid="electrical-tables">
            <section aria-labelledby={stringsId} className="space-y-tight" data-testid="electrical-string-table">
                <div className="flex items-center justify-between gap-tight">
                    <Heading level={3} id={stringsId}>
                        {tTables('strings.heading')}
                    </Heading>
                    <Button
                        variant="secondary"
                        size="sm"
                        text={tTables('downloadCsv')}
                        disabled={strings.length === 0}
                        onClick={() => void download('stringTable', tTables('strings.heading'), stringTableExport(strings, sWords))}
                        data-testid="electrical-string-table-csv"
                    />
                </div>
                {strings.length === 0 ? (
                    <p className="text-xs text-content-muted">{tTables('strings.empty')}</p>
                ) : (
                    <ul className="space-y-tight">
                        {strings.map((row) => {
                            const name = row.designation || t(`symbols.${row.symbol}`);
                            const ref = row.workItemId ? refs.get(row.workItemId) : undefined;
                            return (
                                <ShadedRow as="li" padding="sm" key={row.id} className="space-y-1 text-xs" data-testid="electrical-string-row" data-shape-id={row.id}>
                                    <div className="flex items-center gap-tight">
                                        {creating && !row.workItemId && <Checkbox size="sm" aria-label={tTables('choose', { name })} {...tick(row.id)} />}
                                        <span className="font-semibold text-content-emphasis">{name}</span>
                                        {ref?.access === 'read' && <span className="font-mono text-content-muted">{ref.key}</span>}
                                        <Button variant="secondary" size="sm" className="ml-auto" text={tTables('show')} aria-label={tTables('showLabel', { name })} onClick={() => onShow([row.id])} />
                                    </div>
                                    <dl className="grid grid-cols-[auto_1fr] gap-x-tight gap-y-0.5 text-content-default">
                                        <dt className="text-content-muted">{sWords.header.inputs}</dt>
                                        <dd>{row.inputs.map(sWords.input).join('; ') || tTables('none')}</dd>
                                        <dt className="text-content-muted">{sWords.header.module}</dt>
                                        <dd>
                                            {[
                                                sWords.module(row),
                                                row.modulesInSeries !== undefined ? tTables('strings.modules', { ns: row.modulesInSeries, np: row.stringsInParallel ?? 1 }) : undefined,
                                            ]
                                                .filter(Boolean)
                                                .join(', ') || tTables('none')}
                                        </dd>
                                        {row.layouts.length > 0 && (
                                            <>
                                                <dt className="text-content-muted">{sWords.header.layouts}</dt>
                                                <dd data-testid="electrical-string-layouts">
                                                    {row.layouts.map(sWords.layout).join('; ')}
                                                    {' · '}
                                                    {row.modulesInSeries !== undefined
                                                        ? tTables('strings.placed', { placed: row.placedModules ?? 0, expected: row.modulesInSeries * (row.stringsInParallel ?? 1) })
                                                        : tTables('strings.placedNoExpected', { placed: row.placedModules ?? 0 })}
                                                </dd>
                                            </>
                                        )}
                                        <dt className="text-content-muted">{sWords.header.vocMaxV}</dt>
                                        <dd>{row.vocMaxV !== undefined ? `${language.number(row.vocMaxV)} ${t('units.V')}` : tTables('notComputed')}</dd>
                                        <dt className="text-content-muted">{tTables('strings.vmpRange')}</dt>
                                        <dd>
                                            {row.vmpHotV !== undefined && row.vmpColdV !== undefined
                                                ? `${language.number(row.vmpHotV)} – ${language.number(row.vmpColdV)} ${t('units.V')}`
                                                : tTables('notComputed')}
                                        </dd>
                                        <dt className="text-content-muted">{sWords.header.fuses}</dt>
                                        <dd>{row.fuses.map(sWords.fuse).join('; ') || tTables('none')}</dd>
                                        <dt className="text-content-muted">{sWords.header.cables}</dt>
                                        <dd>{row.cables.map(sWords.cable).join('; ') || tTables('none')}</dd>
                                    </dl>
                                </ShadedRow>
                            );
                        })}
                    </ul>
                )}
            </section>

            <section aria-labelledby={billId} className="space-y-tight" data-testid="electrical-bill-of-materials">
                <div className="flex items-center justify-between gap-tight">
                    <Heading level={3} id={billId}>
                        {tTables('bill.heading')}
                    </Heading>
                    <Button
                        variant="secondary"
                        size="sm"
                        text={tTables('downloadCsv')}
                        disabled={lines.length === 0}
                        onClick={() => void download('billOfMaterials', tTables('bill.heading'), billOfMaterialsExport(tables.billOfMaterials, bWords))}
                        data-testid="electrical-bill-csv"
                    />
                </div>
                <NumberValue
                    id="electrical-conductor-margin"
                    label={tTables('bill.margin')}
                    description={tTables('bill.marginHint')}
                    spec={BILL_OF_MATERIALS_FIELDS.conductorMarginPct}
                    value={billSettings.conductorMarginPct}
                    editable={editable}
                    onCommit={onMarginChange}
                />
                {lines.length === 0 ? (
                    <p className="text-xs text-content-muted">{tTables('bill.empty')}</p>
                ) : (
                    <ul className="space-y-1">
                        {lines.map((line) => {
                            const ids = line.kind === 'conductor' ? line.conductorIds : line.symbolIds;
                            const quantity = line.kind === 'conductor' ? `${language.number(line.orderLengthM)} ${t('units.m')}` : language.number(line.quantity);
                            const note = bWords.note(line);
                            const label = `${quantity} × ${bWords.item(line)}`;
                            return (
                                <ShadedRow as="li" padding="sm" key={line.key} className="flex items-start gap-tight text-xs" data-testid="electrical-bill-line" data-line={line.key}>
                                    {creating && <Checkbox size="sm" aria-label={tTables('choose', { name: label })} {...tick(line.key)} />}
                                    <span className="min-w-0 flex-1">
                                        <span className="font-semibold text-content-emphasis">{label}</span>
                                        <span className="block text-content-default">{bWords.description(line)}</span>
                                        {note && <span className="block text-content-muted">{note}</span>}
                                    </span>
                                    <Button variant="secondary" size="sm" text={tTables('show')} aria-label={tTables('showLabel', { name: label })} onClick={() => onShow(ids)} />
                                </ShadedRow>
                            );
                        })}
                    </ul>
                )}
            </section>
            {creating && (
                <div className="space-y-tight border-t border-border-subtle pt-2">
                    <Button
                        variant="secondary"
                        size="sm"
                        text={rows.length > 0 ? tTables('createCount', { count: rows.length }) : tTables('create')}
                        disabled={rows.length === 0 || rows.length > room}
                        onClick={() => {
                            onCreate(rows);
                            setChosen(new Set());
                        }}
                    />
                    {rows.length > room && <p className="text-xs text-content-error">{tTables('roomLeft', { room })}</p>}
                </div>
            )}
            <div className="flex flex-wrap gap-tight">
                <a href={tenantHref(`/pm/pages/${encodeURIComponent(pageId)}/print`)} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                    {t('print.open')}
                    <span className="sr-only"> {tPrint('opensInNewTab')}</span>
                </a>
                <a href={tenantHref(`/pm/pages/${encodeURIComponent(pageId)}/print?view=pack`)} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                    {t('pack.open')}
                    <span className="sr-only"> {tPrint('opensInNewTab')}</span>
                </a>
            </div>
            <ElectricalPackPanel pageId={pageId} />
        </div>
    );
}
