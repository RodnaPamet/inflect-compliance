'use client';

/**
 * One module's records, for the workspace's owner to take away (Inflect
 * Business P12.3c). An open export offers a file per kind; each download reads
 * every page of that kind before anything is saved (`collectModuleExport`), and
 * a refusal part way, such as the exit window closing, is shown here and saves
 * nothing. A closed window says so: the module's own pages stay closed, and
 * this row never reopens them.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { useTenantContext } from '@/lib/tenant-context-provider';
import { Heading } from '@/components/ui/typography';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiRefusalMessage } from '@/lib/api-error';
import type { ModuleExportStatus } from '@/app-layer/usecases/module-owner-export';

import {
    EXPORT_KIND_LABEL_KEY,
    EXPORT_PHASE_BADGE,
    collectModuleExport,
    downloadModuleExport,
} from './module-export-file';

type Outcome =
    | { readonly kind: 'DONE'; readonly exportKind: string; readonly rows: number }
    | { readonly kind: 'FAILED'; readonly message: string };

export function ModuleExportRow({ status }: { readonly status: ModuleExportStatus }) {
    const t = useTranslations('admin');
    const { tenantSlug } = useTenantContext();
    const [running, setRunning] = useState<{ readonly exportKind: string; readonly rows: number } | null>(null);
    const [outcome, setOutcome] = useState<Outcome | null>(null);
    const moduleName = t(`modules.records.module.${status.module}` as Parameters<typeof t>[0]);

    function kindLabel(exportKind: string): string {
        const key = EXPORT_KIND_LABEL_KEY[exportKind];
        return key ? t(`modules.records.kind.${key}` as Parameters<typeof t>[0]) : exportKind;
    }

    async function download(exportKind: string) {
        setRunning({ exportKind, rows: 0 });
        setOutcome(null);
        const base = `/api/t/${tenantSlug}/admin/module-exports/${status.module}?kind=${encodeURIComponent(exportKind)}`;
        const result = await collectModuleExport(
            status.module,
            exportKind,
            (cursor) => fetch(cursor === null ? base : `${base}&cursor=${encodeURIComponent(cursor)}`),
            (rows) => setRunning({ exportKind, rows }),
        );
        setRunning(null);
        if (result.ok) {
            downloadModuleExport(result.file);
            setOutcome({ kind: 'DONE', exportKind, rows: result.file.rowCount });
            return;
        }
        const fallback = t('modules.records.failedBody');
        setOutcome({
            kind: 'FAILED',
            message:
                result.kind === 'REFUSED'
                    ? apiRefusalMessage(result.body, fallback)
                    : result.kind === 'TOO_LARGE'
                      ? t('modules.records.tooLarge')
                      : fallback,
        });
    }

    if (!status.open) {
        return (
            <li className="space-y-tight" data-testid={`module-export-${status.module}`}>
                <div className="flex flex-wrap items-center gap-tight">
                    <Heading level={3}>{moduleName}</Heading>
                    <StatusBadge variant="neutral">{t('modules.records.closed')}</StatusBadge>
                </div>
                <p className="text-sm text-content-muted" data-testid={`module-export-closed-${status.module}`}>
                    {t('modules.records.windowClosed')}
                </p>
            </li>
        );
    }

    return (
        <li className="space-y-tight" data-testid={`module-export-${status.module}`}>
            <div className="flex flex-wrap items-center gap-tight">
                <Heading level={3}>{moduleName}</Heading>
                <StatusBadge variant={EXPORT_PHASE_BADGE[status.phase]}>
                    {t(`modules.records.phase.${status.phase}` as Parameters<typeof t>[0])}
                </StatusBadge>
            </div>
            {status.kinds.length === 0 ? (
                <p className="text-sm text-content-muted" data-testid={`module-export-nothing-${status.module}`}>
                    {t('modules.records.nothingYet')}
                </p>
            ) : (
                <div className="flex flex-wrap gap-tight">
                    {status.kinds.map((exportKind) => (
                        <Button
                            key={exportKind}
                            variant="secondary"
                            size="sm"
                            disabled={running !== null}
                            onClick={() => {
                                void download(exportKind);
                            }}
                            data-testid={`module-export-${status.module}-${exportKind}`}
                        >
                            {kindLabel(exportKind)}
                        </Button>
                    ))}
                </div>
            )}
            {running && (
                <p className="text-sm text-content-muted" role="status" data-testid={`module-export-running-${status.module}`}>
                    {t('modules.records.running', { kind: kindLabel(running.exportKind), count: running.rows })}
                </p>
            )}
            {outcome?.kind === 'DONE' && (
                <p className="text-sm text-content-muted" role="status" data-testid={`module-export-done-${status.module}`}>
                    {t('modules.records.done', { kind: kindLabel(outcome.exportKind), count: outcome.rows })}
                </p>
            )}
            {outcome?.kind === 'FAILED' && (
                <InlineNotice variant="error" title={t('modules.records.failedHeading')}>
                    <span data-testid={`module-export-failed-${status.module}`}>{outcome.message}</span>
                </InlineNotice>
            )}
        </li>
    );
}
