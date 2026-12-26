'use client';

/**
 * The PM module's settings → Projects → "Deleted" (Islestone module f5): the
 * projects somebody deleted, the last one first, with who deleted each and until
 * when it can come back, and "Restore", which brings back everything in it. It
 * is offered to whoever may delete one (`pm_projects.archive`), and the server
 * names no private project the reader is not in.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { createColumns } from '@/components/ui/table';
import { DELETED_DAYS, type DeletedProjectData } from '@/lib/pm/work-items/deleted-projects';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

import { RowAction, RowActions } from './RowActions';
import { refusalText, SETTINGS_PATHS, useDeletedProjects, useSettingsApi } from './settings-data';

export function DeletedProjectsView({ onBack }: { onBack: () => void }) {
    const t = useTranslations('modules.pm.settings');
    const toast = useToast();
    const { data, error, isLoading } = useDeletedProjects();
    const { send, revalidate } = useSettingsApi();
    const [restoring, setRestoring] = useState<string | null>(null);

    const columns = useMemo(() => {
        const restore = async (project: DeletedProjectData) => {
            setRestoring(project.id);
            try {
                await send('POST', `${SETTINGS_PATHS.project(project.id)}/restore`);
                toast.success(t('projects.deleted.restoredToast', { name: project.name }));
            } catch (err) {
                toast.error(refusalText(err, t('common.failed')));
            }
            // After a refusal too: another person may have restored it, or its days are over.
            await revalidate(SETTINGS_PATHS.deletedProjects, SETTINGS_PATHS.projects);
            setRestoring(null);
        };
        return createColumns<DeletedProjectData>([
            { id: 'name', header: t('projects.col.name'), cell: ({ row }) => <ProjectName isPrivate={row.original.isPrivate}>{row.original.name}</ProjectName> },
            { id: 'key', header: t('projects.col.key'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.keyPrefix}</span> },
            { id: 'deletedAt', header: t('projects.deleted.col.deletedAt'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.deletedAt)}</span> },
            {
                id: 'deletedBy',
                header: t('projects.deleted.col.deletedBy'),
                cell: ({ row }) => row.original.deletedBy ?? <span className="text-content-muted">{t('projects.deleted.formerMember')}</span>,
            },
            { id: 'until', header: t('projects.deleted.col.until'), cell: ({ row }) => <span className="tabular-nums">{formatDateTime(row.original.restorableUntil)}</span> },
            {
                id: 'actions',
                header: t('common.actions'),
                cell: ({ row }) => (
                    <RowActions>
                        <RowAction
                            label={t('projects.deleted.restore')}
                            named={t('projects.deleted.restoreNamed', { name: row.original.name })}
                            disabled={restoring !== null}
                            onClick={() => void restore(row.original)}
                        />
                    </RowActions>
                ),
            },
        ]);
    }, [t, send, revalidate, toast, restoring]);

    return (
        <EntityListPage<DeletedProjectData>
            header={{
                title: t('projects.deleted.title'),
                description: data?.truncated ? t('projects.deleted.truncated') : t('projects.deleted.description', { days: DELETED_DAYS }),
                actions: <Button variant="secondary" text={t('projects.deleted.back')} onClick={onBack} />,
            }}
            table={{
                data: data?.projects ?? [],
                columns,
                loading: isLoading,
                error: error ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: t('projects.deleted.empty'),
                resourceName: (plural: boolean) => (plural ? t('projects.resourcePlural') : t('projects.resource')),
                'data-testid': 'pm-settings-deleted-projects-table',
            }}
        />
    );
}
