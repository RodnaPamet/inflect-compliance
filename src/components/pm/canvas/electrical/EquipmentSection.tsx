'use client';

/**
 * The inspector's equipment library section (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/EquipmentSection.tsx`, sub-phase 4.6b, same
 * licensor; its owner decision 413; its `docs/electrical.md`, "The equipment
 * library"), for a symbol a library kind is picked onto (`EQUIPMENT_KINDS`):
 *
 *   - "From the library": the entries of the kinds the symbol takes; picking
 *     one reads it and COPIES its values onto the shape with its id
 *     (`equipmentChange`), in one change, so one undo. Offered only while the
 *     person may edit the canvas.
 *   - A symbol copied from an entry names it, says when the drawing now
 *     differs from it, and offers "Update from library", which copies the
 *     entry's values again; an entry no longer in the library is said so.
 *     A library change never reaches the drawing by itself.
 *
 * No tldraw: the change goes out through the panel's `onChange`.
 */
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { equipmentChange, equipmentDifferences, type EquipmentEntry } from '@/lib/pm/electrical/equipment';
import { equipmentKindsFor, type ElectricalShapeProps } from '@/lib/pm/electrical/spec';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useEquipmentEntry, useEquipmentList, useEquipmentWrites } from './use-equipment-library';

export interface EquipmentSectionProps {
    shapeId: string;
    props: ElectricalShapeProps;
    editable: boolean;
    onChange: (id: string, change: Record<string, string | number | undefined>) => void;
}

export function EquipmentSection({ shapeId, props, editable, onChange }: EquipmentSectionProps) {
    const t = useTranslations('modules.pm.electrical.equipment');
    const tKinds = useTranslations('modules.pm.electrical.symbols');
    const headingId = useId();
    const kinds = useMemo(() => equipmentKindsFor(props.symbol), [props.symbol]);
    const linkedId = props.equipmentId ?? null;
    const linked = useEquipmentEntry(linkedId);
    const list = useEquipmentList(editable ? kinds : null);
    const { fetchEntry } = useEquipmentWrites();
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<'gone' | 'failed' | null>(null);

    const gone = linked.error instanceof ApiClientError && linked.error.status === 404;
    const differences = linked.data ? equipmentDifferences(props.symbol, props, linked.data).length : 0;
    const options = useMemo<ComboboxOption[] | undefined>(
        () =>
            list.data?.entries.map((e) => ({
                value: e.id,
                label: kinds.length > 1 ? `${e.manufacturer} ${e.model} (${tKinds(e.kind)})` : `${e.manufacturer} ${e.model}`,
            })),
        [list.data, kinds.length, tKinds],
    );

    const copy = async (id: string) => {
        setBusy(true);
        setProblem(null);
        try {
            const entry: EquipmentEntry = await fetchEntry(id);
            onChange(shapeId, equipmentChange(props.symbol, entry));
            void linked.mutate(entry, { revalidate: false });
        } catch (err) {
            setProblem(err instanceof ApiClientError && err.status === 404 ? 'gone' : 'failed');
        } finally {
            setBusy(false);
        }
    };

    if (kinds.length === 0) return null;
    return (
        <section aria-labelledby={headingId} className="space-y-tight rounded-md border border-border-subtle p-2" data-testid="electrical-equipment">
            <Heading level={3} as="h4" id={headingId}>
                {t('heading')}
            </Heading>
            {linkedId && (
                <div className="space-y-tight" data-testid="electrical-equipment-linked">
                    {linked.data ? (
                        <p className="text-xs text-content-default">{t('copiedFrom', { name: `${linked.data.manufacturer} ${linked.data.model}` })}</p>
                    ) : gone ? (
                        <p className="text-xs text-content-muted">{t('gone')}</p>
                    ) : linked.error ? (
                        <p className="text-xs text-content-muted">{t('loadFailed')}</p>
                    ) : (
                        <p className="text-xs text-content-muted">{t('loading')}</p>
                    )}
                    {linked.data && differences > 0 && (
                        <p className="text-xs text-content-muted" data-testid="electrical-equipment-differs">
                            {t('differs', { count: differences })}
                        </p>
                    )}
                    {editable && linked.data && (
                        <Button variant="secondary" size="sm" text={t('update')} loading={busy} onClick={() => void copy(linkedId)} data-testid="electrical-equipment-update" />
                    )}
                </div>
            )}
            {editable && (
                <FormField label={linkedId ? t('pickOther') : t('pick')} description={t('pickHint')}>
                    <Combobox
                        id={`${shapeId}-equipment`}
                        selected={null}
                        setSelected={(o) => {
                            if (o) void copy(o.value);
                        }}
                        options={options}
                        disabled={busy}
                        placeholder={options && options.length === 0 ? t('empty') : t('choose')}
                        searchPlaceholder={t('search')}
                        emptyState={t('noMatch')}
                        matchTriggerWidth
                    />
                </FormField>
            )}
            {problem && (
                <p role="alert" className="text-xs text-content-error">
                    {problem === 'gone' ? t('gone') : t('failed')}
                </p>
            )}
        </section>
    );
}
