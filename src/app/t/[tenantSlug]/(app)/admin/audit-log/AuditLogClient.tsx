'use client';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import Link from 'next/link';
import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { DataTable, createColumns } from '@/components/ui/table';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { StatusBadge } from '@/components/ui/status-badge';
import { buttonVariants } from '@/components/ui/button-variants';
import { auditEntityNounKey, readableAuditCode } from '@/lib/audit/audit-log-display';
import { activityEventToken, activitySubject, activityVerbToken } from '@/lib/audit/activity-humanize';
import { auditActionLabel, auditEntityLabel } from '@/lib/audit/audit-code-labels';

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// listAuditLogPage → AuditLogRepository.listPage, projected by the server page
// to what the table shows. createdAt is an ISO string; `action` and `entity`
// are the stored codes, made readable here; `details` is already the text to
// show (`auditLogDetailsText`).
export interface AuditLogRow {
    id: string;
    createdAt: string;
    action: string;
    entity: string;
    details: string | null;
    /** Whose rights the change was made with, and the agent behind it (`auditLogActor`). */
    userName: string | null;
    /**
     * Who the row is about: the name or address the read resolved from the id
     * the row carries, the bare id once that person no longer exists, or null
     * when the row names nobody (#5950).
     */
    person: string | null;
}

interface AuditLogClientProps {
    auditLog: AuditLogRow[];
    /** The next (older) page, or null when this page holds the oldest entry. */
    olderHref: string | null;
    /** The first (newest) page, or null when this IS the first page. */
    newestHref: string | null;
    translations: {
        time: string;
        user: string;
        action: string;
        entity: string;
        details: string;
        person: string;
        noEntries: string;
        older: string;
        newest: string;
        pages: string;
    };
}

/**
 * R13-PR10 — Audit log table extracted from the admin landing
 * (formerly the "Audit log" tab inside `AdminClient.tsx`) into a
 * dedicated page so admin landing reads as a pure pill-nav surface.
 */
export function AuditLogClient({ auditLog, olderHref, newestHref, translations: t }: AuditLogClientProps) {
    const tx = useTranslations('admin');
    const tEntity = useTranslations('dashboard.activity.entity');
    const tChip = useTranslations('admin.auditActionChip');
    const tCodes = useTranslations('auditCodes');
    const actionLabel = useCallback((action: string, entity: string) => {
        // Every code the source writes has its own label in `auditCodes`. A
        // code the catalog does not hold falls back to composition: a
        // whole-action event has its own label, a known verb on a known entity
        // is composed in the catalog ("Risk created" / "Създаване на риск"), a
        // generic bare verb (`UPDATE`) takes the row's entity. Past that, the
        // code as words.
        const labelled = auditActionLabel(tCodes, action);
        if (labelled !== null) return labelled;
        const event = activityEventToken(action);
        if (event) return tChip(`event.${event}`);
        const { token } = activityVerbToken(action);
        if (token) {
            const verb = tChip(`verb.${token}`);
            const subject = activitySubject(action);
            const nounKey = subject.bare ? auditEntityNounKey(entity) : subject.nounKey;
            if (nounKey) return capitalise(tChip('composed', { entity: tEntity(nounKey), verb }));
            if (subject.bare) return capitalise(verb);
        }
        return readableAuditCode(action);
    }, [tChip, tEntity, tCodes]);
    const entityLabel = useCallback((entity: string) => {
        // The catalog's label; else the dashboard feed's noun; else the code as words.
        const labelled = auditEntityLabel(tCodes, entity);
        if (labelled !== null) return labelled;
        const key = auditEntityNounKey(entity);
        if (key === null) return readableAuditCode(entity);
        const noun = tEntity(key);
        return noun.charAt(0).toUpperCase() + noun.slice(1);
    }, [tEntity, tCodes]);
    const logColumns = useMemo(() => createColumns<AuditLogRow>([
        {
            id: 'time',
            header: t.time,
            accessorFn: (e) => e.createdAt,
            cell: ({ getValue }) => <span className="whitespace-nowrap">{formatDateTime(getValue())}</span>,
        },
        {
            id: 'user',
            header: t.user,
            accessorFn: (e) => e.userName || '—',
            cell: ({ getValue }) => <span>{getValue()}</span>,
        },
        {
            id: 'action',
            header: t.action,
            accessorFn: (e) => actionLabel(e.action, e.entity),
            // A label can be a long phrase ("Предоставяне на членство в
            // работното пространство"); it wraps inside its card on a phone
            // rather than running past it.
            cell: ({ getValue }) => (
                <StatusBadge variant="info" className="max-w-full whitespace-normal">
                    {getValue()}
                </StatusBadge>
            ),
        },
        {
            id: 'entity',
            header: t.entity,
            accessorFn: (e) => entityLabel(e.entity),
            cell: ({ getValue }) => <span>{getValue()}</span>,
        },
        {
            id: 'person',
            header: t.person,
            accessorFn: (e) => e.person || '—',
            cell: ({ getValue }) => <span className="max-w-xs truncate">{getValue()}</span>,
        },
        {
            accessorKey: 'details',
            header: t.details,
            cell: ({ getValue }) => <span className="text-content-muted max-w-xs truncate">{getValue()}</span>,
        },
    ]), [t, entityLabel, actionLabel]);

    return (
        <ListPageShell.Body>
            <DataTable
                fillBody
                data={auditLog}
                columns={logColumns}
                getRowId={(e) => e.id}
                selectionEnabled={false}
                emptyState={t.noEntries}
                resourceName={(p) => (p ? tx('auditLogEntries') : tx('auditLogEntry'))}
                data-testid="audit-log-table"
            />
            {olderHref !== null || newestHref !== null ? (
                <nav aria-label={t.pages} className="mt-3 flex justify-center gap-tight" id="audit-log-pages">
                    {newestHref !== null ? (
                        <Link
                            href={newestHref}
                            id="audit-log-newest"
                            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                        >
                            {t.newest}
                        </Link>
                    ) : null}
                    {olderHref !== null ? (
                        <Link
                            href={olderHref}
                            id="audit-log-older"
                            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                        >
                            {t.older}
                        </Link>
                    ) : null}
                </nav>
            ) : null}
        </ListPageShell.Body>
    );
}
