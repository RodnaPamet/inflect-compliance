/**
 * The PM module's owner export (Islestone module 8.3a): what a workspace's owner
 * takes away, contract `inflect-pm-export/1`.
 *
 * Data only, read by the Platform's export registry (`src/lib/modules/exports.ts`)
 * through a seam, and by the module's own "Export everything"
 * (`src/app-layer/usecases/pm/workspace-export.ts`): both doors read the same
 * pages. The reads are the module's own usecase, loaded when a page is asked
 * for, so a reader of the registry does not load the database client.
 *
 * What each kind holds is in `src/lib/pm/export/shapes.ts`, and every model and
 * column that is in none of them is in `src/lib/pm/export/left-out.ts` with the
 * reason why.
 */
import type { ModuleExporter } from '../export-types';

/** The kinds of `inflect-pm-export/1`, in the order a full export reads them. */
export const PM_EXPORT_KINDS = [
    'people',
    'firms',
    'settings',
    'teams',
    'calendars',
    'cycles',
    'item-types',
    'type-fields',
    'labels',
    'recipient-lists',
    'goals',
    'initiatives',
    'projects',
    'key-prefixes',
    'milestones',
    'custom-fields',
    'items',
    'item-links',
    'item-relations',
    'item-old-keys',
    'item-history',
    'imported-changes',
    'repeats',
    'reviews',
    'comments',
    'mentions',
    'pages',
    'page-versions',
    'files',
    'time-entries',
    'timesheets',
    'rates',
    'capacity',
    'time-off',
    'checklists',
    'checklist-versions',
    'checklist-records',
    'intake-forms',
    'intake-requests',
    'status-report-definitions',
    'status-reports',
    'automation-rules',
    'item-templates',
    'project-templates',
    'views',
    'dashboards',
    'webhooks',
    'equipment',
    'agent-sessions',
    'agent-entries',
    'imports',
    'imported-records',
] as const;
export type PmExportKind = (typeof PM_EXPORT_KINDS)[number];

export const PM_EXPORTER: ModuleExporter = {
    contract: 'inflect-pm-export/1',
    kinds: PM_EXPORT_KINDS,
    // One switch for both doors (`PM_WORKSPACE_EXPORT`), read when asked.
    isOpen: async () => (await import('@/lib/pm/export/switch')).isWorkspaceExportOpen(),
    readPage: async (db, scope, kind, cursor, take) => {
        const { readPmExportPage } = await import('@/app-layer/usecases/pm/owner-export');
        return readPmExportPage(db, scope, kind, cursor, take);
    },
    files: {
        kind: 'files' satisfies PmExportKind,
        isOpen: async () => (await import('@/lib/pm/files/config')).isPmFilesOpen(),
        find: async (db, scope, fileId) => {
            const { findPmExportFile } = await import('@/app-layer/usecases/pm/owner-export');
            return findPmExportFile(db, scope, fileId);
        },
    },
};
