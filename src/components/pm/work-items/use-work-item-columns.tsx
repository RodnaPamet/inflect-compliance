'use client';

/**
 * The PM work-item list's columns (key, title, state, priority, assignee, due
 * date, and behind the column gear created, updated and type), shared by the
 * list layout and My Work's sections so every list reads the same (Islestone
 * module A3; Islestone's `use-work-item-columns.tsx`, same licensor). A5c adds the page's project's custom fields, hidden until the
 * column gear (or a saved view) shows them.
 */
import { Paperclip } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { WIDE_CELL } from '@/components/pm/wide-cell';
import { createColumns } from '@/components/ui/table';
import type { ColumnDef } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { countedEstimate } from '@/lib/pm/work-items/estimate';
import type { WorkItemRow } from '@/lib/pm/work-items/types';

import { DelegateMark, PriorityBadge, ReviewBadge, StateBadge } from './badges';
import { memberLabel, useMembers, useWorkConfig } from './data/use-work-config';
import { customFieldText } from './fields/custom-field-format';
import { EstimateText } from './fields/EstimateInput';

/**
 * `extended` (the list, which has the column gear) adds the columns the gear
 * hides until chosen. My Work has no gear: it reads the six and, with
 * `review`, where each item's review stands (A13d); with `delegate`, the agent
 * it is handed to (6.3b).
 */
export function useWorkItemColumns({ extended = false, review = false, delegate = false }: { extended?: boolean; review?: boolean; delegate?: boolean } = {}) {
    const tCols = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const { byId: memberById } = useMembers();
    return useMemo(() => {
        const memberName = (id: string | null) => (id ? memberLabel(memberById.get(id)) : null);
        const always: Array<ColumnDef<WorkItemRow>> = [
            { id: 'key', header: tCols('col.key'), cell: ({ row }) => <span className="font-mono text-xs text-content-muted">{row.original.key}</span> },
            {
                id: 'title',
                header: tCols('col.title'),
                cell: ({ row }) => (
                    // My Work has no column gear to make room with, so a long title gives way to its last column.
                    <span className={cn('text-content-emphasis', !extended && WIDE_CELL)}>
                        {row.original.title}
                        {/* A7d: the series mark, on the item a repeat is set on and on each copy it made. */}
                        {(row.original.repeats || row.original.recurrenceId) && (
                            <span className="ml-2 rounded border border-border-subtle px-1 text-xs text-content-muted">
                                {row.original.repeats ? tCols('repeat.badgeRepeats') : tCols('repeat.badgeOccurrence')}
                            </span>
                        )}
                        {/* A31c: the item's own files, a count and no column or filter, read with the list. */}
                        {!!row.original.attachmentCount && (
                            <span className="ml-2 inline-flex items-center gap-0.5 text-xs text-content-muted" title={tCols('attachments.paperclip', { count: row.original.attachmentCount })}>
                                <Paperclip className="size-3" aria-hidden="true" />
                                <span aria-hidden="true">{row.original.attachmentCount}</span>
                                <span className="sr-only">{tCols('attachments.paperclip', { count: row.original.attachmentCount })}</span>
                            </span>
                        )}
                    </span>
                ),
            },
            { id: 'state', header: tCols('col.state'), cell: ({ row }) => <StateBadge name={config.stateById.get(row.original.stateId)?.name} category={row.original.stateCategory} /> },
            { id: 'priority', header: tCols('col.priority'), cell: ({ row }) => <PriorityBadge priority={row.original.priority} /> },
            {
                id: 'assignee',
                header: tCols('col.assignee'),
                cell: ({ row }) => memberName(row.original.assigneeId) ?? <span className="text-content-muted">{tCols('detail.unassigned')}</span>,
            },
            { id: 'due', header: tCols('col.dueDate'), cell: ({ row }) => formatDate(row.original.dueDate, '') },
            ...(extended || review ? [{ id: 'review', header: tCols('col.review'), cell: ({ row }) => <ReviewBadge review={row.original.review} /> } satisfies ColumnDef<WorkItemRow>] : []),
            ...(extended || delegate ? [{ id: 'delegate', header: tCols('col.delegate'), cell: ({ row }) => <DelegateMark delegate={row.original.delegate} /> } satisfies ColumnDef<WorkItemRow>] : []),
        ];
        if (!extended) return createColumns<WorkItemRow>(always);
        return createColumns<WorkItemRow>([
            ...always,
            { id: 'created', header: tCols('col.created'), cell: ({ row }) => formatDate(row.original.createdAt) },
            { id: 'updated', header: tCols('col.updated'), cell: ({ row }) => formatDate(row.original.updatedAt) },
            { id: 'type', header: tCols('col.type'), cell: ({ row }) => config.typeById.get(row.original.typeId)?.name ?? '' },
            {
                // A6c: the item's cycle, by its name or number.
                id: 'cycle',
                header: tCols('col.cycle'),
                cell: ({ row }) => {
                    const cycle = row.original.cycleId ? config.cycleById.get(row.original.cycleId) : undefined;
                    return cycle ? cycle.name?.trim() || tCols('cycle.numbered', { number: cycle.number }) : '';
                },
            },
            {
                // A7b: the item's milestone, by its name.
                id: 'milestone',
                header: tCols('col.milestone'),
                cell: ({ row }) => (row.original.milestoneId ? config.milestoneById.get(row.original.milestoneId)?.name ?? '' : ''),
            },
            // A10a: whom an open item waits on, a person or (8.4h) a firm.
            { id: 'waitingOn', header: tCols('col.waitingOn'), cell: ({ row }) => row.original.waitingOnFirm?.name ?? (row.original.waitingOnUserId ? (memberName(row.original.waitingOnUserId) ?? tCols('detail.formerMember')) : '') },
            {
                // A19b: the estimate in the item's team's unit; blank for none, or for a team that does not estimate.
                id: 'estimate',
                header: tCols('col.estimate'),
                cell: ({ row }) => {
                    const unit = config.estimateUnitOfTeam(row.original.teamId);
                    return <EstimateText unit={unit} value={countedEstimate(unit, row.original)} />;
                },
            },
            ...config.customFields
                .filter((f) => !f.archived)
                .map((field): ColumnDef<WorkItemRow> => ({
                    id: `cf:${field.id}`,
                    header: field.name,
                    cell: ({ row }) => {
                        const value = row.original.customFields?.[field.id];
                        const text = customFieldText(field, value, (id) => memberLabel(memberById.get(id)), tCols('customFields.checked'));
                        if (field.type === 'URL' && typeof value === 'string' && /^https?:\/\//.test(value)) {
                            return (
                                <TextLink external href={value} target="_blank" rel="noopener noreferrer nofollow" className="max-w-full font-normal wrap-anywhere" onClick={(e) => e.stopPropagation()}>
                                    {text}
                                </TextLink>
                            );
                        }
                        return text;
                    },
                })),
        ]);
    }, [tCols, config, memberById, extended, review, delegate]);
}

/** The column gear's columns: the six by default, the rest hidden until chosen. */
export function useWorkItemColumnChoices() {
    const tChoice = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    return useMemo(
        () => [
            { id: 'key', label: tChoice('col.key') },
            { id: 'title', label: tChoice('col.title'), alwaysVisible: true },
            { id: 'state', label: tChoice('col.state') },
            { id: 'priority', label: tChoice('col.priority') },
            { id: 'assignee', label: tChoice('col.assignee') },
            { id: 'due', label: tChoice('col.dueDate') },
            { id: 'created', label: tChoice('col.created'), defaultVisible: false },
            { id: 'updated', label: tChoice('col.updated'), defaultVisible: false },
            { id: 'type', label: tChoice('col.type'), defaultVisible: false },
            { id: 'cycle', label: tChoice('col.cycle'), defaultVisible: false },
            { id: 'milestone', label: tChoice('col.milestone'), defaultVisible: false },
            { id: 'waitingOn', label: tChoice('col.waitingOn'), defaultVisible: false },
            { id: 'review', label: tChoice('col.review'), defaultVisible: false },
            { id: 'delegate', label: tChoice('col.delegate'), defaultVisible: false },
            { id: 'estimate', label: tChoice('col.estimate'), defaultVisible: false },
            ...config.customFields.filter((f) => !f.archived).map((f) => ({ id: `cf:${f.id}`, label: f.name, defaultVisible: false })),
        ],
        [tChoice, config],
    );
}
