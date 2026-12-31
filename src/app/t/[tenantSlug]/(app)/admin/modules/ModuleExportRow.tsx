'use client';

/**
 * One module's records, for the workspace's owner to take away (Inflect
 * Business P12.3c). An open export offers a file per kind; each download reads
 * every page of that kind before anything is saved (`collectModuleExport`), and
 * a refusal part way, such as the exit window closing, is shown here and saves
 * nothing. A module with more kinds than `KINDS_AS_BUTTONS` (Islestone's, 8.3a)
 * offers them in a list, with everything in one file first. A module that keeps
 * files lists them to be downloaded one by one (`ModuleExportFiles`, 8.1b). A kind that
 * asks for access the owner does not hold is named with what it needs, and is left out of
 * the one file (`ModuleExportWithheld`, #6956). In the
 * exit window the row says until when, since this is where it has to be done. A closed
 * window says so: the module's own pages stay closed, and this row never reopens them. An
 * owner who took restricted access for the export gives it back there too.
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
import type { ModuleExportStatus, WithheldExportKind } from '@/app-layer/usecases/module-owner-export';

import { ModuleExportFiles } from './ModuleExportFiles';
import { ModuleExportWithheld } from './ModuleExportWithheld';
import {
    EXPORT_KIND_LABEL_KEY,
    EXPORT_PHASE_BADGE,
    collectModuleExport,
    collectWholeModuleExport,
    downloadModuleExport,
    downloadWholeModuleExport,
    piecesAreKept,
} from './module-export-file';

/** Past this many kinds, a button for each is a wall of buttons. */
const KINDS_AS_BUTTONS = 8;
/** The choice of every kind at once. No kind has this name: a kind is lower case. */
const EVERYTHING = 'EVERYTHING';

type Outcome =
    | { readonly kind: 'DONE'; readonly exportKind: string; readonly rows: number; readonly leftOut: number }
    | { readonly kind: 'FAILED'; readonly message: string };

function takeLostFocus(line: HTMLParagraphElement | null): void {
    if (document.activeElement === null || document.activeElement === document.body) line?.focus();
}

export interface ModuleExportRowProps {
    readonly status: ModuleExportStatus;
    /** The owner changed their own access here: with nothing left to show, the row says so. */
    readonly accessChanged: boolean;
    readonly onChanged: () => void;
}

export function ModuleExportRow({ status, accessChanged, onChanged }: ModuleExportRowProps) {
    const t = useTranslations('admin');
    const { tenantSlug } = useTenantContext();
    const [running, setRunning] = useState<{ readonly exportKind: string; readonly rows: number } | null>(null);
    const [unanswered, setUnanswered] = useState(false);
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

    /** The access a withheld kind still asks for, by the names the Members page gives it. */
    function accessLabel(needs: WithheldExportKind['needs']): string {
        return needs.map((key) => t(`roles.actions.${key.slice(key.indexOf('.') + 1)}` as Parameters<typeof t>[0])).join(', ');
    }

    async function download(exportKind: string) {
        setRunning({ exportKind, rows: 0 });
        setUnanswered(false);
        setOutcome(null);
        const pageOf = (kind: string, cursor: string | null) => {
            const base = `${exportUrl}?kind=${encodeURIComponent(kind)}`;
            return fetch(cursor === null ? base : `${base}&cursor=${encodeURIComponent(cursor)}`);
        };
        const done = (rows: number, leftOut = 0) => {
            setRunning(null);
            setOutcome({ kind: 'DONE', exportKind, rows, leftOut });
        };
        const diskFull = () => {
            setRunning(null);
            setOutcome({ kind: 'FAILED', message: t('modules.records.diskFull') });
        };
        const how = { onUnanswered: setUnanswered };
        let result;
        if (exportKind === EVERYTHING && status.open) {
            result = await collectWholeModuleExport(status, pageOf, (_kind, rows) => setRunning({ exportKind, rows }), how);
            if (result.ok) {
                if (!(await piecesAreKept(result.file.lines))) return diskFull();
                downloadWholeModuleExport(result.file);
                return done(result.file.rowCount, status.withheld.length);
            }
        } else {
            result = await collectModuleExport(status.module, exportKind, (cursor) => pageOf(exportKind, cursor), (rows) => setRunning({ exportKind, rows }), how);
            if (result.ok) {
                if (!(await piecesAreKept(result.file.rows))) return diskFull();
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
                {accessChanged && !status.ownAccess && (
                    // The button that had the focus is gone with the access.
                    <p ref={takeLostFocus} tabIndex={-1} role="status" className="text-sm text-content-muted" data-testid={`module-export-access-gone-${status.module}`}>
                        {t('modules.records.accessTakenBack')}
                    </p>
                )}
                {status.ownAccess && (
                    <>
                        <p className="text-sm text-content-muted">{t('modules.records.accessKept')}</p>
                        <ModuleExportWithheld tenantSlug={tenantSlug} withheld={[]} ownAccess={status.ownAccess} kindLabel={kindLabel} accessLabel={accessLabel} onChanged={onChanged} />
                    </>
                )}
            </li>
        );
    }

    const needsOf = new Map(status.withheld.map((w) => [w.kind, w.needs]));
    const optionOf = (value: string) => {
        const needs = needsOf.get(value);
        return { value, label: kindLabel(value), ...(needs && { disabledTooltip: t('modules.records.withheldNeeds', { access: accessLabel(needs) }) }) };
    };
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
                        options={[EVERYTHING, ...status.kinds].map(optionOf)}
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
                    {status.kinds.filter((kind) => !needsOf.has(kind)).map((exportKind) => (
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
                    {unanswered && ` ${t('modules.records.unanswered')}`}
                </p>
            )}
            {outcome?.kind === 'DONE' && (
                <p className="text-sm text-content-muted" role="status" data-testid={`module-export-done-${status.module}`}>
                    {outcome.exportKind === EVERYTHING
                        ? t(outcome.leftOut > 0 ? 'modules.records.doneExcept' : 'modules.records.doneEverything', { count: outcome.rows })
                        : t('modules.records.done', { kind: kindLabel(outcome.exportKind), count: outcome.rows })}
                </p>
            )}
            {outcome?.kind === 'FAILED' && (
                <InlineNotice variant="error" title={t('modules.records.failedHeading')}>
                    <span data-testid={`module-export-failed-${status.module}`}>{outcome.message}</span>
                </InlineNotice>
            )}
            <ModuleExportWithheld
                tenantSlug={tenantSlug}
                withheld={status.withheld}
                ownAccess={status.ownAccess}
                kindLabel={kindLabel}
                accessLabel={accessLabel}
                onChanged={onChanged}
            />
            {status.filesKind && (
                <Button variant="ghost" size="sm" aria-expanded={filesShown} onClick={() => setFilesShown(!filesShown)} data-testid={`module-export-${status.module}-files`}>
                    {filesShown ? t('modules.records.filesHide') : t('modules.records.filesShow')}
                </Button>
            )}
            {status.filesKind && filesShown && <ModuleExportFiles exportUrl={exportUrl} filesKind={status.filesKind} moduleName={moduleName} />}
        </li>
    );
}
