'use client';

/**
 * One import (Islestone module A39b; Islestone's `ImportView.tsx`, sub-phase
 * 5.5a, same licensor; its owner decisions 725 to 741): the file as read, then
 * the steps in order: the mapping, the people the file names, what the import
 * will do ("Check the file", the dry run), its progress, and what it did, with
 * the refused rows to download, "Import again" and "Undo import", which asks for
 * the project's key prefix. Every button follows the import's `viewer`, asked on
 * the server; a write names the version it read.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { refusalText } from '@/components/pm/settings/settings-data';
import { TypedConfirmModal } from '@/components/pm/settings/TypedConfirmModal';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { useToast } from '@/components/ui/hooks';
import type { WorkImportDto } from '@/lib/pm/import/types';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

import { ChooseCsvButton } from './ChooseCsvButton';
import { CodeList, CountsTable, useImportCode } from './ImportCounts';
import { ImportMapping } from './ImportMapping';
import { ImportPeople } from './ImportPeople';
import { IMPORT_PATHS, useImportWrites, useWorkImport, type ImportAct } from './use-imports';

/** The acts the import takes now, in order; the first that moves it on is the page's primary. */
function actsOf(imp: WorkImportDto): Array<{ act: ImportAct; say: string; forward: boolean }> {
    const { viewer } = imp;
    return [
        { act: 'import' as const, say: 'import', forward: true, may: viewer.import },
        { act: 'resume' as const, say: 'resume', forward: true, may: viewer.resume },
        { act: 'dry-run' as const, say: 'checkFile', forward: true, may: viewer.dryRun },
        { act: 'stop' as const, say: 'stop', forward: false, may: viewer.stop },
        { act: 'cancel' as const, say: 'cancel', forward: false, may: viewer.cancel },
    ].filter((a) => a.may);
}

export function ImportView({ importId, open, back }: { importId: string; /** The deployment's switch, `PM_IMPORTS`. */ open: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.import');
    const { data: imp, error } = useWorkImport(importId, open);
    return (
        <EntityDetailLayout
            back={back}
            title={imp?.file?.fileName ?? t('title')}
            meta={imp && <span className="text-sm text-content-muted">{t(`status.${imp.status}`)}</span>}
            loading={open && !imp && !error}
            error={!imp && error ? refusalText(error, t('loadFailed')) : null}
        >
            {!open && <p className="text-sm text-content-muted">{t('closed')}</p>}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {refusalText(error, t('loadFailed'))}
                </p>
            )}
            {imp && (
                <>
                    <FileCard imp={imp} />
                    {(imp.viewer.setMapping || imp.mapping) && <ImportMapping key={imp.version} imp={imp} />}
                    {imp.dryRun && <ImportPeople imp={imp} />}
                    <CheckCard imp={imp} />
                    {imp.outcome && <OutcomeCard imp={imp} />}
                </>
            )}
        </EntityDetailLayout>
    );
}

function FileCard({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const tenantHref = useTenantHref();
    const say = useImportCode();
    const { file } = imp;
    return (
        <Card as="section" aria-labelledby="pm-import-file" className="space-y-tight">
            <Heading level={2} id="pm-import-file">
                {t('fileHeading')}
            </Heading>
            {file && <p className="text-sm">{t('fileLine', { rows: file.rowCount, columns: file.headers.length, encoding: file.encoding, delimiter: t(`delimiter.${file.delimiter === '\t' ? 'tab' : file.delimiter === ';' ? 'semicolon' : 'comma'}`) })}</p>}
            {file && !file.encodingCertain && <p className="text-sm text-content-muted">{t('encodingGuessed')}</p>}
            {imp.previousImportId && (
                <p className="text-sm">
                    <Link className="underline" href={tenantHref(`/admin/pm/import/${imp.previousImportId}`)}>
                        {t('previousImport')}
                    </Link>
                </p>
            )}
            {imp.failureCode && (
                <p role="alert" className="text-sm text-content-error">
                    {t('failed', { code: say(imp.failureCode) })}
                </p>
            )}
            {imp.project && <p className="text-sm">{t('projectLine', { prefix: imp.project.keyPrefix, name: imp.project.name })}</p>}
        </Card>
    );
}

/** What the import will do, and the acts it takes now. */
function CheckCard({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const { act } = useImportWrites(imp.id);
    const [busy, setBusy] = useState<ImportAct | null>(null);
    const { dryRun, progress, status } = imp;
    const acts = actsOf(imp);
    const forward = acts.find((a) => a.forward)?.act;

    const run = async (which: ImportAct) => {
        setBusy(which);
        try {
            await act(which, imp.version);
        } catch (err) {
            toast.error(refusalText(err, t('actFailed')));
        } finally {
            setBusy(null);
        }
    };

    return (
        <Card as="section" aria-labelledby="pm-import-check" className="space-y-default">
            <Heading level={2} id="pm-import-check">
                {t('checkHeading')}
            </Heading>
            {status === 'CHECKING' && (
                <p role="status" className="text-sm">
                    {t('checking')}
                </p>
            )}
            {dryRun ? (
                <>
                    <p className="text-sm">{t('dryRunLine', { rows: dryRun.rows, kept: dryRun.keys.kept, renumbered: dryRun.keys.renumbered })}</p>
                    <CountsTable counts={dryRun.counts} caption={t('willDo')} />
                    <CodeList codes={dryRun.refused} label={t('willRefuse')} />
                    <CodeList codes={dryRun.notes} label={t('notes')} />
                    {dryRun.blocking > 0 && (
                        <p role="alert" className="text-sm text-content-error">
                            {t('blocking', { count: dryRun.blocking })}
                        </p>
                    )}
                </>
            ) : (
                status !== 'CHECKING' && <p className="text-sm text-content-muted">{t('notChecked')}</p>
            )}
            {progress && (status === 'IMPORTING' || status === 'UNDOING' || status === 'STOPPED') && (
                <p role="status" className="text-sm" data-testid="pm-import-progress">
                    {t('progressLine', { done: progress.done, total: progress.total, percent: Math.min(100, Math.round((progress.done / Math.max(1, progress.total)) * 100)) })}
                </p>
            )}
            {acts.length > 0 && (
                <div className="flex flex-wrap gap-tight">
                    {acts.map((a) => (
                        <Button key={a.act} id={`pm-import-${a.act}`} variant={a.act === forward ? 'primary' : 'secondary'} text={t(a.say)} disabled={busy !== null} loading={busy === a.act} onClick={() => void run(a.act)} />
                    ))}
                </div>
            )}
        </Card>
    );
}

/** What the import did, its refused rows, and what may follow it. */
function OutcomeCard({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const apiUrl = useTenantApiUrl();
    const { undo } = useImportWrites(imp.id);
    const [undoing, setUndoing] = useState(false);
    const outcome = imp.outcome!;
    const word = imp.viewer.undo ? imp.undoConfirmation : null;
    return (
        <Card as="section" aria-labelledby="pm-import-outcome" className="space-y-default">
            <Heading level={2} id="pm-import-outcome">
                {t('outcomeHeading')}
            </Heading>
            {imp.completedAt && <p className="text-sm">{t('completedAt', { at: formatDateTime(imp.completedAt) })}</p>}
            <CountsTable counts={outcome.counts} caption={t('didDo')} />
            <CodeList codes={outcome.refused} label={t('refused')} />
            {outcome.peopleGone > 0 && <p className="text-sm">{t('peopleGone', { count: outcome.peopleGone })}</p>}
            {imp.undo && <p className="text-sm">{t('undone', { deleted: imp.undo.deleted, kept: imp.undo.kept })}</p>}
            <div className="flex flex-wrap gap-tight">
                {Object.values(outcome.refused).some((n) => n > 0) && (
                    <a href={apiUrl(IMPORT_PATHS.refused(imp.id))} download className={buttonVariants({ variant: 'secondary' })} id="pm-import-refused">
                        {t('downloadRefused')}
                    </a>
                )}
                {imp.viewer.importAgain && <ChooseCsvButton id="pm-import-again" variant="secondary" label={t('importAgain')} previousImportId={imp.id} />}
                {word && <Button id="pm-import-undo" variant="destructive" text={t('undo')} onClick={() => setUndoing(true)} />}
            </div>
            {word && imp.undoUntil && <p className="text-xs text-content-muted">{t('undoUntil', { on: formatDate(imp.undoUntil) })}</p>}
            {word && (
                <TypedConfirmModal
                    open={undoing}
                    onOpenChange={setUndoing}
                    title={t('undo')}
                    body={t('undoBody', { prefix: word })}
                    word={word}
                    fieldLabel={t('undoField', { prefix: word })}
                    confirmLabel={t('undo')}
                    onConfirm={() => undo(word, imp.version).then(() => null, (err: unknown) => refusalText(err, t('actFailed')))}
                />
            )}
        </Card>
    );
}
