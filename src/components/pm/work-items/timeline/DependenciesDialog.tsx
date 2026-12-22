'use client';

/**
 * An item's dependencies on the timeline, the keyboard way (Islestone module
 * A15; in Islestone's `TimelineDependencies.tsx`, same licensor; its decisions
 * 195 and 203): the row's "blocked by" and "blocks" relations, each removable
 * through the undo toast, and an add form that names the relation it will
 * create before it is confirmed.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Heading } from '@inflect/ui/components/ui/typography';
import type { ScheduledTimeline, TimelineEdge, TimelineRow } from '@/lib/pm/work-items/timeline';

import { itemLabel } from './AddDependencyDialog';

type Direction = 'blockedBy' | 'blocks';

export function DependenciesDialog({
    data,
    row,
    linkable,
    onAdd,
    onRemove,
    onClose,
}: {
    data: ScheduledTimeline;
    row: TimelineRow;
    /** The items a dependency may join (`editableRows().dependencies`). */
    linkable: ReadonlySet<string>;
    onAdd: (fromId: string, toId: string) => Promise<string | null>;
    onRemove: (edge: TimelineEdge, label: string) => void;
    onClose: () => void;
}) {
    const tDeps = useTranslations('modules.pm.workItems.timeline.dependency');
    const rows = useMemo(() => new Map(data.rows.map((r) => [r.id, r])), [data.rows]);
    const blockedBy = data.edges.filter((e) => e.toId === row.id && rows.has(e.fromId));
    const blocks = data.edges.filter((e) => e.fromId === row.id && rows.has(e.toId));
    const [direction, setDirection] = useState<Direction>('blockedBy');
    const [otherId, setOtherId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const linked = new Set([...blockedBy.map((e) => e.fromId), ...blocks.map((e) => e.toId)]);
    const otherOptions: ComboboxOption[] = data.rows
        .filter((r) => r.id !== row.id && linkable.has(r.id) && !linked.has(r.id))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map((r) => ({ value: r.id, label: itemLabel(r) }));
    const directionOptions: ComboboxOption[] = (['blockedBy', 'blocks'] as const).map((d) => ({ value: d, label: tDeps(`direction.${d}`, { key: row.key }) }));
    const other = otherId ? rows.get(otherId) : undefined;
    const pair = other ? (direction === 'blockedBy' ? { from: other, to: row } : { from: row, to: other }) : null;

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!pair) return;
        setBusy(true);
        const failure = await onAdd(pair.from.id, pair.to.id);
        setBusy(false);
        setError(failure);
        if (!failure) setOtherId(null);
    };
    const edgeLabel = (e: TimelineEdge) => tDeps('relation', { from: rows.get(e.fromId)!.key, to: rows.get(e.toId)!.key });
    const list = (heading: string, id: string, edges: TimelineEdge[], otherOf: (e: TimelineEdge) => TimelineRow) => (
        <section aria-labelledby={id} className="space-y-tight">
            <Heading level={3} id={id}>
                {heading}
            </Heading>
            {edges.length === 0 ? (
                <p className="text-sm text-content-muted">{tDeps('none')}</p>
            ) : (
                <ul className="space-y-tight text-sm">
                    {edges.map((e) => (
                        <li key={e.id} className="flex items-center justify-between gap-default">
                            <span>
                                <span className="font-mono text-xs">{otherOf(e).key}</span> {otherOf(e).title}
                            </span>
                            <Button type="button" variant="secondary" size="sm" text={tDeps('remove')} aria-label={tDeps('removeLabel', { relation: edgeLabel(e) })} onClick={() => onRemove(e, edgeLabel(e))} />
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );

    return (
        <Modal
            showModal
            setShowModal={(v) => {
                const next = typeof v === 'function' ? v(true) : v;
                if (!next) onClose();
            }}
            title={tDeps('manageTitle', { key: row.key })}
            onClose={onClose}
        >
            <Modal.Header title={tDeps('manageTitle', { key: row.key })} description={row.title} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <div className="space-y-section" data-testid="pm-dependencies-dialog">
                        {list(tDeps('blockedByHeading'), 'pm-dependencies-blocked-by', blockedBy, (e) => rows.get(e.fromId)!)}
                        {list(tDeps('blocksHeading'), 'pm-dependencies-blocks', blocks, (e) => rows.get(e.toId)!)}
                        <section aria-labelledby="pm-dependencies-add" className="space-y-default">
                            <Heading level={3} id="pm-dependencies-add">
                                {tDeps('addHeading')}
                            </Heading>
                            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                                <FormField label={tDeps('directionLabel')}>
                                    <Combobox
                                        id="pm-dependencies-direction"
                                        selected={directionOptions.find((o) => o.value === direction) ?? null}
                                        setSelected={(o) => o && setDirection(o.value as Direction)}
                                        options={directionOptions}
                                        caret
                                        hideSearch
                                        buttonProps={{ 'aria-label': tDeps('directionLabel') }}
                                    />
                                </FormField>
                                <FormField label={tDeps('otherLabel')}>
                                    <Combobox
                                        id="pm-dependencies-other"
                                        selected={otherOptions.find((o) => o.value === otherId) ?? null}
                                        setSelected={(o) => setOtherId(o ? o.value : null)}
                                        options={otherOptions}
                                        caret
                                        placeholder={tDeps('otherPlaceholder')}
                                        buttonProps={{ 'aria-label': tDeps('otherLabel') }}
                                    />
                                </FormField>
                            </div>
                            {pair && (
                                <p className="text-sm" data-testid="pm-dependencies-question">
                                    {tDeps('question', { from: pair.from.key, to: pair.to.key })}
                                </p>
                            )}
                            {error && (
                                <p role="alert" className="text-sm text-content-error">
                                    {error}
                                </p>
                            )}
                        </section>
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" text={tDeps('close')} onClick={onClose} />
                        <Button id="pm-dependencies-add-confirm" type="submit" variant="primary" text={tDeps('confirm')} disabled={!pair || busy} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
