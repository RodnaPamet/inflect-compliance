'use client';

/**
 * One import (Islestone module A39b; Islestone's `ImportView.tsx`, sub-phase
 * 5.5a, same licensor; its owner decisions 725 to 741): the file as read, then
 * the steps in order: the mapping, the people the file names, what the import
 * will do and what it will leave ("Check the file", the dry run), its progress,
 * and what it did, with the refused rows to download, "Import again" and "Undo
 * import", which asks for the project's key prefix. A Jira import (A39e; sub-phase 5.5b) shows its site,
 * project and filter in place of the file, a Linear import (A40b) its workspace and
 * team, and either can read its source again. Every button
 * follows the import's `viewer`, asked on the server; a write names the version it
 * read.
 */
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { refusalText } from '@/components/pm/settings/settings-data';
import { TypedConfirmModal } from '@/components/pm/settings/TypedConfirmModal';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { useToast } from '@/components/ui/hooks';
import { TextLink } from '@/components/ui/text-link';
import { formatBytes } from '@/lib/format-bytes';
import type { WorkImportDto } from '@/lib/pm/import/types';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';

import { ChooseCsvButton } from './ChooseCsvButton';
import { CodeList, CountsTable, importKey, useImportCode } from './ImportCounts';
import { ImportLeft } from './ImportLeft';
import { ImportMapping } from './ImportMapping';
import { ImportPeople } from './ImportPeople';
import { IMPORT_PATHS, useImportWrites, useWorkImport, type ImportAct } from './use-imports';

const JiraMappingEditor = dynamic(() => import('./JiraMappingEditor').then((m) => m.JiraMappingEditor), { ssr: false });
const LinearMappingEditor = dynamic(() => import('./LinearMappingEditor').then((m) => m.LinearMappingEditor), { ssr: false });
const TrackerImportAgain = dynamic(() => import('./TrackerMapping').then((m) => m.TrackerImportAgain), { ssr: false });

/** What an import of a tracker names: a Jira project or a Linear team, by its key and name. */
function trackerOf({ jira, linear }: WorkImportDto) {
    if (jira) return { ...jira.catalogue.project, view: jira, own: 'jira' as const };
    return linear ? { ...linear.catalogue.team, view: linear, own: 'linear' as const } : null;
}

/** The acts the import takes now, in order; the first that moves it on is the page's primary. */
function actsOf(imp: WorkImportDto): Array<{ act: ImportAct; say: string; forward: boolean; fresh?: true }> {
    const { viewer } = imp;
    const tracker = trackerOf(imp);
    return [
        { act: 'import' as const, say: 'import', forward: true, may: viewer.import },
        { act: 'resume' as const, say: 'resume', forward: true, may: viewer.resume },
        { act: 'dry-run' as const, say: importKey(imp.sourceKind, 'checkFile'), forward: true, may: viewer.dryRun },
        // A second look at the source itself: without it, a dry run plans the copy the last one kept.
        { act: 'dry-run' as const, say: `${tracker?.own ?? 'jira'}.readAgain`, forward: false, fresh: true as const, may: viewer.dryRun && tracker !== null && imp.dryRun !== null },
        { act: 'stop' as const, say: 'stop', forward: false, may: viewer.stop },
        { act: 'cancel' as const, say: 'cancel', forward: false, may: viewer.cancel },
    ].filter((a) => a.may);
}

export function ImportView({ importId, open, back }: { importId: string; /** The deployment's switch, `PM_IMPORTS`. */ open: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.import');
    const { data: imp, error } = useWorkImport(importId, open);
    const tracker = imp ? trackerOf(imp) : null;
    return (
        <EntityDetailLayout
            back={back}
            title={tracker ? t('jira.title', { key: tracker.key, site: tracker.view.site }) : (imp?.file?.fileName ?? t('title'))}
            meta={imp && <span className="text-sm text-content-muted">{t(tracker && imp.status === 'CHECKING' ? 'jira.statusChecking' : `status.${imp.status}`)}</span>}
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
                    {(imp.viewer.setMapping || (tracker ? tracker.view.mapping : imp.mapping)) && <MappingCard key={imp.version} imp={imp} />}
                    {imp.dryRun && <ImportPeople imp={imp} />}
                    <CheckCard imp={imp} />
                    {/* While it runs, the line of its progress says how far it is; what it did is counted once it stops. */}
                    {imp.outcome && imp.status !== 'IMPORTING' && <OutcomeCard imp={imp} />}
                </>
            )}
        </EntityDetailLayout>
    );
}

/** The mapping, by the source. */
function MappingCard({ imp }: { imp: WorkImportDto }) {
    if (imp.jira) return <JiraMappingEditor imp={imp} />;
    return imp.linear ? <LinearMappingEditor imp={imp} /> : <ImportMapping imp={imp} />;
}

function FileCard({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const tenantHref = useTenantHref();
    const say = useImportCode(imp.sourceKind);
    const { file, jira } = imp;
    const tracker = trackerOf(imp);
    return (
        <Card as="section" aria-labelledby="pm-import-file" className="space-y-tight">
            <Heading level={2} id="pm-import-file">
                {t(tracker ? `${tracker.own}.heading` : 'fileHeading')}
            </Heading>
            {tracker && <p className="text-sm">{t('jira.projectLine', { site: tracker.view.site, key: tracker.key, name: tracker.name })}</p>}
            {jira?.jql && <p className="text-sm text-content-muted">{t('jira.jqlLine', { jql: jira.jql })}</p>}
            {tracker?.view.sourceRemoved && <p className="text-sm text-content-muted">{t(`${tracker.own}.sourceRemoved`)}</p>}
            {file && <p className="text-sm">{t('fileLine', { rows: file.rowCount, columns: file.headers.length, encoding: file.encoding, delimiter: t(`delimiter.${file.delimiter === '\t' ? 'tab' : file.delimiter === ';' ? 'semicolon' : 'comma'}`) })}</p>}
            {file && !file.encodingCertain && <p className="text-sm text-content-muted">{t('encodingGuessed')}</p>}
            {imp.previousImportId && (
                <p className="text-sm">
                    <TextLink href={tenantHref(`/admin/pm/import/${imp.previousImportId}`)} tone="underline">
                        {t('previousImport')}
                    </TextLink>
                </p>
            )}
            {imp.failureCode && (
                <p role="alert" className="text-sm text-content-error">
                    {t('failed', { code: say(imp.failureCode) })}
                </p>
            )}
            {imp.project && (
                <p className="text-sm">
                    <ProjectName isPrivate={imp.project.isPrivate}>{t('projectLine', { prefix: imp.project.keyPrefix, name: imp.project.name })}</ProjectName>
                </p>
            )}
        </Card>
    );
}

/** What the import will do, and the acts it takes now. */
function CheckCard({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const { act } = useImportWrites(imp.id);
    const [busy, setBusy] = useState<string | null>(null);
    const { dryRun, progress, sourceKind, status } = imp;
    const tracker = trackerOf(imp);
    const staging = tracker?.view.staging;
    const key = (k: string) => importKey(sourceKind, k);
    const acts = actsOf(imp);
    const forward = acts.find((a) => a.forward);

    const run = async ({ act: which, say, fresh }: (typeof acts)[number]) => {
        setBusy(say);
        try {
            await act(which, imp.version, fresh ? { fresh } : undefined);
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
                    {tracker && staging && !staging.done ? t(`${tracker.own}.staging`, { count: staging.issues }) : t(key('checking'))}
                </p>
            )}
            {dryRun ? (
                <>
                    <p className="text-sm">{t(key('dryRunLine'), { rows: dryRun.rows, kept: dryRun.keys.kept, renumbered: dryRun.keys.renumbered })}</p>
                    {/* The project of the undone import was private, and the one this makes is again (8.4d). */}
                    {dryRun.privateTo !== undefined && !imp.project && <p className="text-sm">{t('privateAgain', { count: dryRun.privateTo })}</p>}
                    <CountsTable counts={dryRun.counts} caption={t('willDo')} />
                    <CodeList kind={sourceKind} codes={dryRun.refused} label={t(key('willRefuse'))} />
                    <CodeList kind={sourceKind} codes={dryRun.notes} label={t(key('notes'))} />
                    {tracker && <TrackerExtras dryRun={dryRun} />}
                    {dryRun.blocking > 0 && (
                        <p role="alert" className="text-sm text-content-error">
                            {t(key('blocking'), { count: dryRun.blocking })}
                        </p>
                    )}
                </>
            ) : (
                status !== 'CHECKING' && <p className="text-sm text-content-muted">{t(key('notChecked'))}</p>
            )}
            <ImportLeft kind={sourceKind} dryRun={dryRun} />
            {progress && (status === 'IMPORTING' || status === 'UNDOING' || status === 'STOPPED') && (
                <p role="status" className="text-sm" data-testid="pm-import-progress">
                    {t(key('progressLine'), { done: progress.done, total: progress.total, percent: Math.min(100, Math.round((progress.done / Math.max(1, progress.total)) * 100)) })}
                </p>
            )}
            {acts.length > 0 && (
                <div className="flex flex-wrap gap-tight">
                    {acts.map((a) => (
                        <Button key={a.say} id={`pm-import-${a.act}${a.fresh ? '-fresh' : ''}`} variant={a === forward ? 'primary' : 'secondary'} text={t(a.say)} disabled={busy !== null} loading={busy === a.say} onClick={() => void run(a)} />
                    ))}
                </div>
            )}
        </Card>
    );
}

/** What a tracker's dry run found beyond the counts: the changes it keeps and the attachments' size. */
function TrackerExtras({ dryRun }: { dryRun: NonNullable<WorkImportDto['dryRun']> }) {
    const t = useTranslations('modules.pm.import');
    const locale = useLocale();
    const { attachmentBytes = 0, changes } = dryRun;
    return (
        <ul className="list-disc pl-6 text-sm" data-testid="pm-import-extras">
            {changes !== undefined && <li>{t('jira.changesLine', { count: changes })}</li>}
            {attachmentBytes > 0 && <li>{t('jira.attachmentBytes', { size: formatBytes(attachmentBytes, locale) })}</li>}
        </ul>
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
            <CodeList kind={imp.sourceKind} codes={outcome.refused} label={t(importKey(imp.sourceKind, 'refused'))} />
            {outcome.peopleGone > 0 && <p className="text-sm">{t('peopleGone', { count: outcome.peopleGone })}</p>}
            {imp.undo && <p className="text-sm">{t('undone', { deleted: imp.undo.deleted, kept: imp.undo.kept })}</p>}
            <div className="flex flex-wrap gap-tight">
                {Object.values(outcome.refused).some((n) => n > 0) && (
                    <a href={apiUrl(IMPORT_PATHS.refused(imp.id))} download className={buttonVariants({ variant: 'secondary' })} id="pm-import-refused">
                        {t(importKey(imp.sourceKind, 'downloadRefused'))}
                    </a>
                )}
                {imp.viewer.importAgain && (trackerOf(imp) ? <TrackerImportAgain imp={imp} /> : <ChooseCsvButton id="pm-import-again" variant="secondary" label={t('importAgain')} previousImportId={imp.id} />)}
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
