/**
 * The project module's part of a one-person export (F4 step 6), reached only
 * through Platform's registry (`usecases/person-export/hooks.ts`) and the
 * module's declared entry point `src/lib/modules/pm/person-export.ts`.
 *
 * It reads the module's manifest (`src/lib/modules/pm/person-export-manifest.ts`):
 * the person's project memberships, time entries and timesheets, time off,
 * capacity, reviews, watches and preferences, and the records that name them.
 * A private project's rows are read too: the workspace answers for what it
 * holds.
 *
 * @module app-layer/usecases/pm/person-export
 */
import { collectPersonSection } from '@/lib/dsar-person-export/collect';
import { PM_PERSON_EXPORT_MANIFEST } from '@/lib/modules/pm/person-export-manifest';
import type { ModulePersonExporter } from '../person-export/types';

export const pmPersonExporter: ModulePersonExporter = {
    async read(db, tenantId, person) {
        return collectPersonSection(db, PM_PERSON_EXPORT_MANIFEST, person, { tenantId });
    },
};
