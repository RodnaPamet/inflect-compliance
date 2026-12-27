'use client';

/**
 * One module's records, for the workspace's owner to take away (Inflect
 * Business P12.3c). An open export offers a file per kind; each download reads
 * every page of that kind before anything is saved (`collectModuleExport`), and
 * a refusal part way, such as the exit window closing, is shown here and saves
 * nothing. A module with more kinds than `KINDS_AS_BUTTONS` (Islestone's, 8.3a)
 * offers them in a list, with everything in one file first. A module that keeps
 * files lists them to be downloaded one by one (`ModuleExportFiles`, 8.1b). In the
 * exit window the row says until when, since this is where it has to be done. A closed
 * window says so: the module's own pages stay closed, and this row never reopens them.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { useTenantContext } from '@/lib/tenant-context-provider';
import { Heading } from '@/components/ui/typography';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { StatusBadge } from '@/components/ui/status-badge';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiRefusalMessage } from '@/lib/api-error';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { ModuleExportStatus } from '@/app-layer/usecases/module-owner-export';

import { ModuleExportFiles } from './ModuleExportFiles';
import {
    EXPORT_KIND_LABEL_KEY,
    EXPORT_PHASE_BADGE,
    collectModuleExport,
    collectWholeModuleExport,
    downloadModuleExport,
    downloadWholeModuleExport,
} from './module-export-file';

/** Past this many kinds, a button for each is a wall of buttons. */
const KINDS_AS_BUTTONS = 8;
/** The choice of every kind at once. No kind has this name: a kind is lower case. */
const EVERYTHING = 'EVERYTHING';

type Outcome =
    | { readonly kind: 'DONE'; readonly exportKind: string; readonly rows: number }
    | { readonly kind: 'FAILED'; readonly message: string };

export function ModuleExportRow({ status }: { readonly status: ModuleExportStatus }) {
    const t = useTranslations('admin');
    const { tenantSlug } = useTenantContext();
    const [running, setRunning] = useState<{ readonly exportKind: string; readonly rows: number } | null>(null);
    const [outcome, setOutcome] = useState<Outcome | null>(null);
    const [chosen, setChosen] = useState(EVERYTHING);
    const [filesShown, setFilesShown] = useState(false);
    const exportUrl = `/api/t/${tenantSlug}/admin/module-exports/${status.module}`;
    const moduleName = t(`modules.records.module.${status.module}` as Parameters<typeof t>[0]);

    function kindLabel(exportKind: string): string {
        if (exportKind === EVERYTHING) return t('modules.records.everything');
        const key = EXPORT_KIND_LABEL_KEY[exportKind];
        return key ? t(`modules.records.kind.${key}` as Parameters<typeof t>[0]) : exportKind;
    }

    async function download(exportKind: string) {
        setRunning({ exportKind, rows: 0 });
        setOutcome(null);
        const pageOf = (kind: string, cursor: string | null) => {
            const base = `${exportUrl}?kind=${encodeURIComponent(kind)}`;
            return fetch(cursor === null ? base : `${base}&cursor=${encodeURIComponent(cursor)}`);
        };
        const done = (rows: number) => {
            setRunning(null);
            setOutcome({ kind: 'DONE', exportKind, rows });
        };
        let result;
        if (exportKind === EVERYTHING && status.open) {
            result = await collectWholeModuleExport(status.module, status.kinds, pageOf, (_kind, rows) => setRunning({ exportKind, rows }));
            if (result.ok) {
                downloadWholeModuleExport(result.file);
                return done(result.file.rowCount);
            }
        } else {
            result = await collectModuleExport(status.module, exportKind, (cursor) => pageOf(exportKind, cursor), (rows) => setRunning({ exportKind, rows }));
            if (result.ok) {
                downloadModuleExport(result.file);
                return done(result.file.rowCount);
            }
        }
        setRunning(null);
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
            {status.until && (
                <p className="text-sm text-content-emphasis" data-testid={`module-export-until-${status.module}`}>
                    {t('modules.records.until', { date: formatDate(status.until) })}
                </p>
            )}
            {status.kinds.length === 0 ? (
                <p className="text-sm text-content-muted" data-testid={`module-export-nothing-${status.module}`}>
                    {t('modules.records.nothingYet')}
                </p>
            ) : status.kinds.length > KINDS_AS_BUTTONS ? (
                <div className="flex flex-wrap items-center gap-tight">
                    <Combobox
                        id={`module-export-kind-${status.module}`}
                        options={[EVERYTHING, ...status.kinds].map((value) => ({ value, label: kindLabel(value) }))}
                        selected={{ value: chosen, label: kindLabel(chosen) }}
                        setSelected={(option) => option && setChosen(option.value)}
                        disabled={running !== null}
                        caret
                        searchPlaceholder={t('modules.records.searchKinds')}
                        buttonProps={{ 'aria-label': t('modules.records.chooseLabel') }}
                    />
                    <Button
                        variant="secondary"
                        size="sm"
                        disabled={running !== null}
                        onClick={() => {
                            void download(chosen);
                        }}
                        data-testid={`module-export-${status.module}-download`}
                    >
                        {t('modules.records.download')}
                    </Button>
                </div>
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
                    {running.exportKind === EVERYTHING
                        ? t('modules.records.runningEverything', { count: running.rows })
                        : t('modules.records.running', { kind: kindLabel(running.exportKind), count: running.rows })}
                </p>
            )}
            {outcome?.kind === 'DONE' && (
                <p className="text-sm text-content-muted" role="status" data-testid={`module-export-done-${status.module}`}>
                    {outcome.exportKind === EVERYTHING
                        ? t('modules.records.doneEverything', { count: outcome.rows })
                        : t('modules.records.done', { kind: kindLabel(outcome.exportKind), count: outcome.rows })}
                </p>
            )}
            {outcome?.kind === 'FAILED' && (
                <InlineNotice variant="error" title={t('modules.records.failedHeading')}>
                    <span data-testid={`module-export-failed-${status.module}`}>{outcome.message}</span>
                </InlineNotice>
            )}
            {status.filesKind && (
                <Button variant="ghost" size="sm" aria-expanded={filesShown} onClick={() => setFilesShown(!filesShown)} data-testid={`module-export-${status.module}-files`}>
                    {filesShown ? t('modules.records.filesHide') : t('modules.records.filesShow')}
                </Button>
            )}
            {status.filesKind && filesShown && <ModuleExportFiles exportUrl={exportUrl} filesKind={status.filesKind} moduleName={moduleName} />}
        </li>
    );
}
