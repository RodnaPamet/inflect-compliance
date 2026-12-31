'use client';

/**
 * The workspace owner's module records (Inflect Business P12.3c): every
 * module whose records the owner may take away now, or whose exit window has
 * closed, read from the Platform export route (P12.2a), which answers while the
 * module's own pages are closed (a lapse, a suspension, the exit window after
 * a plan ends). A module the organization does not hold, one not released
 * here, and one not sold by the module are left out, and with none left the
 * section renders nothing.
 *
 * Each module's status is its own read, named in a record over every module,
 * so a module added to `GrantedModuleId` fails `tsc` here until it is read.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Button } from '@/components/ui/button';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import type { ModuleExportStatus } from '@/app-layer/usecases/module-owner-export';

import { ModuleExportRow } from './ModuleExportRow';

/**
 * An export the owner can see: open, its window closed, or closed another way while the
 * owner still holds access taken for it. `changed`: the owner changed that access just now,
 * and the row stays to say what came of it.
 */
function isShown(status: ModuleExportStatus | undefined, changed: boolean): status is ModuleExportStatus {
    return status !== undefined && (status.open || status.reason === 'MODULE_EXPORT_WINDOW_CLOSED' || status.ownAccess !== undefined || changed);
}

export function ModuleRecordsSection() {
    const t = useTranslations('admin');
    // Tenant-relative paths: `useTenantSWR` adds `/api/t/<slug>` itself.
    const reads: Record<GrantedModuleId, ReturnType<typeof useTenantSWR<ModuleExportStatus>>> = {
        CRM: useTenantSWR<ModuleExportStatus>('/admin/module-exports/CRM'),
        ERP: useTenantSWR<ModuleExportStatus>('/admin/module-exports/ERP'),
        PM: useTenantSWR<ModuleExportStatus>('/admin/module-exports/PM'),
    };

    const [changed, setChanged] = useState<readonly GrantedModuleId[]>([]);

    const failed = GRANTED_MODULES.filter((m) => reads[m].error);
    const shown = GRANTED_MODULES.flatMap((m) => {
        const status = reads[m].data;
        return isShown(status, changed.includes(m)) ? [status] : [];
    });
    if (failed.length === 0 && shown.length === 0) return null;

    return (
        <section
            className="space-y-compact rounded-lg border border-border-subtle p-5"
            aria-labelledby="module-records-heading"
            data-testid="module-records"
        >
            <Heading level={2} id="module-records-heading">
                {t('modules.records.title')}
            </Heading>
            <p className="max-w-3xl text-sm text-content-muted">{t('modules.records.description')}</p>
            {failed.length > 0 && (
                <InlineNotice variant="error" title={t('modules.records.loadFailed')}>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                            for (const m of failed) void reads[m].mutate();
                        }}
                        data-testid="module-records-retry"
                    >
                        {t('modules.records.retry')}
                    </Button>
                </InlineNotice>
            )}
            {shown.length > 0 && (
                <ul className="space-y-default">
                    {shown.map((status) => (
                        <ModuleExportRow
                            key={status.module}
                            status={status}
                            accessChanged={changed.includes(status.module)}
                            onChanged={() => {
                                setChanged((before) => [...before, status.module]);
                                void reads[status.module].mutate();
                            }}
                        />
                    ))}
                </ul>
            )}
        </section>
    );
}
