'use client';

/**
 * The work items, projects and written pages an answer of the assistant names
 * (Islestone module 6.4b; pages 6.4e), each as the reader may see it now. The
 * assistant sends ids and keys alone; the title, the state, the assignee and
 * the due date come from the module's own reads, made as the reader
 * (`GET /pm/work-items/refs`, `GET /pm/projects`, `GET /pm/pages/refs`). One
 * that is gone, and one the reader may no longer see, say the same.
 */
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';

import { AnswerLink, type LinkedRecord, type ModuleRecordsProps } from '@/components/assistant/answer-links';
import { usePageRefs, useWorkItemRefs } from '@/components/pm/pages/editor/use-page-references';
import { ReviewBadge, StateBadge } from '@/components/pm/work-items/badges';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { TEXT_LINK_HIT_AREA } from '@/components/ui/text-link';
import { ApiClientError } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate } from '@inflect/ui/lib/format-date';

/** A line of its own, so a finger gets the area a stand-alone link has. */
const ROW_LINK = `block ${TEXT_LINK_HIT_AREA}`;

export function AnswerRecords({ records, onFollow }: ModuleRecordsProps) {
    const items = useMemo(() => records.filter((r) => r.kind === 'work-item'), [records]);
    const projects = records.filter((r) => r.kind === 'project');
    const pages = useMemo(() => records.filter((r) => r.kind === 'page'), [records]);
    return (
        <>
            {items.length > 0 && <Items records={items} onFollow={onFollow} />}
            {projects.length > 0 && <Projects records={projects} onFollow={onFollow} />}
            {pages.length > 0 && <Pages records={pages} onFollow={onFollow} />}
        </>
    );
}

function Records({ label, children }: { label: string; children: ReactNode }) {
    return (
        <ul aria-label={label} className="divide-y divide-border-subtle rounded-md border border-border-subtle text-sm" data-testid="pm-answer-records">
            {children}
        </ul>
    );
}

/** A record with nothing of it to show: its key, which the answer names too, and why. A page has no key, and its reference is an id. */
function KeyOnly({ record, access }: { record: LinkedRecord; access: 'loading' | 'none' }) {
    const tWhy = useTranslations('modules.pm.pages.editor.refs');
    return (
        <li className="px-3 py-2 text-content-muted" data-access={access}>
            {record.kind !== 'page' && <span className="font-mono text-xs">{record.ref}</span>} {access === 'none' ? tWhy('noAccess') : tWhy('loading')}
        </li>
    );
}

function Items({ records, onFollow }: ModuleRecordsProps) {
    const tItems = useTranslations('modules.pm.assistant.records');
    const tItem = useTranslations('modules.pm.pages.editor.refs');
    const ids = useMemo(() => records.map((r) => r.id), [records]);
    const refs = useWorkItemRefs(ids);
    const { byId } = useMembers([...refs.values()].some((r) => r.access === 'read' && r.assigneeId !== null));
    return (
        <Records label={tItems('items')}>
            {records.map((record) => {
                const item = refs.get(record.id);
                if (item?.access !== 'read') return <KeyOnly key={record.id} record={record} access={item ? 'none' : 'loading'} />;
                return (
                    <li key={record.id} className="flex flex-col gap-1 px-3 py-2" data-access="read">
                        <AnswerLink href={record.href} onFollow={onFollow} className={ROW_LINK}>
                            <span className="font-mono text-xs">{item.key}</span> {item.title}
                        </AnswerLink>
                        {/* A badge does not wrap: the short review mark, and a name longer than a phone is cut, not scrolled to. */}
                        <span className="flex flex-wrap items-center gap-x-default gap-y-1 overflow-hidden text-xs text-content-muted">
                            <StateBadge name={item.stateName} category={item.stateCategory} />
                            <span className="wrap-anywhere">
                                {item.assigneeId ? (memberLabel(byId.get(item.assigneeId)) ?? tItem('somebody')) : tItem('unassigned')}
                            </span>
                            {item.dueDate && <span>{tItem('due', { date: formatDate(item.dueDate) })}</span>}
                            <ReviewBadge review={item.review} compact />
                        </span>
                    </li>
                );
            })}
        </Records>
    );
}

function Projects({ records, onFollow }: ModuleRecordsProps) {
    const tProjects = useTranslations('modules.pm.assistant.records');
    // Archived ones too: the reader still sees them, and "No access" would be untrue.
    const { data, error } = useTenantSWR<Array<{ id: string; name: string }>>('/pm/projects?includeArchived=true');
    const answered = data !== undefined || (error instanceof ApiClientError && error.status === 403);
    return (
        <Records label={tProjects('projects')}>
            {records.map((record) => {
                const project = data?.find((p) => p.id === record.id);
                if (!project) return <KeyOnly key={record.id} record={record} access={answered ? 'none' : 'loading'} />;
                return (
                    <li key={record.id} className="px-3 py-3" data-access="read">
                        <AnswerLink href={record.href} onFollow={onFollow} className={ROW_LINK}>
                            {project.name}
                        </AnswerLink>
                    </li>
                );
            })}
        </Records>
    );
}

function Pages({ records, onFollow }: ModuleRecordsProps) {
    const tPages = useTranslations('modules.pm.assistant.records');
    const refs = usePageRefs(useMemo(() => records.map((r) => r.id), [records]));
    return (
        <Records label={tPages('pages')}>
            {records.map((record) => {
                const page = refs.get(record.id);
                if (page?.access !== 'read') return <KeyOnly key={record.id} record={record} access={page ? 'none' : 'loading'} />;
                return (
                    <li key={record.id} className="px-3 py-3" data-access="read">
                        <AnswerLink href={record.href} onFollow={onFollow} className={ROW_LINK}>
                            {page.title}
                        </AnswerLink>
                    </li>
                );
            })}
        </Records>
    );
}
