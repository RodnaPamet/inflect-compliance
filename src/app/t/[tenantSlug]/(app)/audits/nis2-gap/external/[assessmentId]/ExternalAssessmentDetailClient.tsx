'use client';

/**
 * ONE EXTERNAL NIS2 GAP ASSESSMENT (#6287, epic #6286).
 *
 * Where a client's NIS2 evidence is dropped in. Each file is stored
 * (deduplicated by hash) and then read in the background; the table
 * shows where each one is: reading, read (with how many passages), or why it
 * could not be read. The files belong to the assessment alone and never enter
 * the evidence register (owner decision 2 of #6286).
 *
 * The page sends one file per request, so each file has its own progress and
 * its own refusal, and a refused file does not stop the rest of a folder.
 *
 * A file too large for one request is sent in pieces and handed to the uploads
 * panel (`@/lib/upload/any-size`).
 *
 * A ZIP is stored as it is and unpacked in the background (#6294): the
 * Archives section shows how far each one is, then what it held, with every
 * file that was not taken named with its reason. Its documents join the table
 * below as files of their own.
 *
 * Two tabs: the evidence, and its evaluation (#6288, `ExternalEvaluationPanel`).
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { FileDropzone, type FileUploadHandler } from '@/components/ui/FileDropzone';
import { DataTable, createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { ProgressBar } from '@/components/ui/progress-bar';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { formatDate } from '@inflect/ui/lib/format-date';
import { formatBytes } from '@/lib/format-bytes';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { extractMutationError } from '@/lib/mutations';
import { apiErrorMessage } from '@/lib/api-error';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { uploadWithProgress, UploadHttpError } from '@/lib/upload/upload-with-progress';
import { goesInPieces, sendInPieces } from '@/lib/upload/any-size';
import { useUploadSaved } from '@/lib/upload/use-upload-saved';
import { ExternalEvaluationPanel } from './ExternalEvaluationPanel';

type DetailTab = 'evidence' | 'evaluation';

/** The types the server reads into text. The server is the authority. */
export const EXTERNAL_ASSESSMENT_ACCEPT = '.pdf,.doc,.docx,.txt,.csv,.zip';
/** How often the page re-reads while a file is still being read. */
const READING_POLL_MS = 3000;

export type ExternalFileStatus = 'PENDING' | 'READY' | 'UNREADABLE' | 'WITHHELD' | 'FAILED';

export interface ExternalAssessmentFile {
    id: string;
    originalName: string;
    status: ExternalFileStatus;
    statusReason: string | null;
    chunkCount: number;
    charCount: number;
    sizeBytes: number;
    extractedAt: string | null;
    createdAt: string;
}

export type ExternalArchiveStatus = 'PENDING' | 'UNPACKED' | 'FAILED';

export interface ExternalAssessmentArchive {
    id: string;
    originalName: string;
    status: ExternalArchiveStatus;
    statusReason: string | null;
    entryCount: number;
    addedCount: number;
    duplicateCount: number;
    refusedCount: number;
    entries: Array<{ name: string; outcome: 'ADDED' | 'DUPLICATE' | 'REFUSED'; code?: string }>;
    /** Both absent from a response of a build before archives of any size. */
    progress?: { done: number; total: number } | null;
    waitsForRoom?: boolean;
    createdAt: string;
    finishedAt: string | null;
}

export interface ExternalAssessmentDetail {
    id: string;
    title: string;
    status: string;
    createdAt: string;
    files: ExternalAssessmentFile[];
    /** Absent from a response of a build before #6294. */
    archives?: ExternalAssessmentArchive[];
}

interface UploadResult {
    added: Array<{ id: string; originalName: string }>;
    duplicates: Array<{ originalName: string }>;
    refused: Array<{ originalName: string; code: string }>;
    archives?: Array<{ id: string; originalName: string }>;
}

const ARCHIVE_VARIANT: Record<ExternalArchiveStatus, StatusBadgeVariant> = {
    PENDING: 'info',
    UNPACKED: 'success',
    FAILED: 'error',
};

const STATUS_VARIANT: Record<ExternalFileStatus, StatusBadgeVariant> = {
    PENDING: 'info',
    READY: 'success',
    UNREADABLE: 'warning',
    WITHHELD: 'warning',
    FAILED: 'error',
};

/** A file whose read can be tried again (mirrors `REREADABLE_STATUSES`). */
export function isRereadable(status: ExternalFileStatus): boolean {
    return status === 'FAILED' || status === 'UNREADABLE';
}

export function ExternalAssessmentDetailClient({
    tenantSlug,
    assessmentId,
    canRun,
}: {
    tenantSlug: string;
    assessmentId: string;
    canRun: boolean;
}) {
    const locale = useLocale();
    const t = useTranslations('audits');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const [rereading, setRereading] = useState<ReadonlySet<string>>(new Set());
    const [tab, setTab] = useState<DetailTab>('evidence');

    const path = CACHE_KEYS.audits.nis2ExternalDetail(assessmentId);
    const { data, error, isLoading, mutate } = useTenantSWR<ExternalAssessmentDetail>(path, {
        // The default would swallow every other ask.
        dedupingInterval: READING_POLL_MS - 1000,
        // Files are read, and archives unpacked, in the background: keep
        // asking while any is still going.
        refreshInterval: (latest?: ExternalAssessmentDetail) =>
            latest?.files.some((f) => f.status === 'PENDING') ||
            latest?.archives?.some((a) => a.status === 'PENDING')
                ? READING_POLL_MS
                : 0,
    });

    const collecting = data?.status === 'DRAFT';
    const mayWrite = canRun && collecting;
    const files = useMemo(() => (data?.files ?? []).filter((f) => !hidden.has(f.id)), [data, hidden]);
    const readyCount = files.filter((f) => f.status === 'READY').length;
    const readingCount = files.filter((f) => f.status === 'PENDING').length;
    const archives = data?.archives ?? [];
    const unpackingCount = archives.filter((a) => a.status === 'PENDING').length;

    const reasonText = useCallback(
        (code: string) =>
            typeof t.has === 'function' && t.has(`nis2External.reason.${code}`)
                ? t(`nis2External.reason.${code}`)
                : t('nis2External.reason.unknown', { code }),
        [t],
    );

    const onUpload = useCallback<FileUploadHandler>(
        async (file, { onProgress, signal, handOver }) => {
            if (goesInPieces(file)) {
                const purpose = /\.zip$/i.test(file.name) ? 'NIS2_EXTERNAL_ARCHIVE' : 'NIS2_EXTERNAL_FILE';
                await sendInPieces(apiUrl('/uploads'), file, { purpose, targetId: assessmentId });
                return handOver();
            }
            const form = new FormData();
            form.append('file', file);
            let result: UploadResult;
            try {
                result = await uploadWithProgress<UploadResult>(
                    apiUrl(`${path}/files`),
                    form,
                    { onProgress: (p) => onProgress(p.percent), signal },
                );
            } catch (err) {
                if (err instanceof UploadHttpError) {
                    throw new Error(apiErrorMessage(err.parsedBody, t('nis2External.uploadFailed')));
                }
                throw err;
            }
            const refused = result.refused[0];
            if (refused) throw new Error(reasonText(refused.code));
            if (result.duplicates.length > 0) throw new Error(t('nis2External.duplicate'));
            const archive = result.archives?.[0];
            if (archive) toast.info(t('nis2External.archive.queued', { name: archive.originalName }));
            return result;
        },
        [apiUrl, assessmentId, path, t, reasonText, toast],
    );
    // A large file joins the table, and a large ZIP the archives, once it has arrived.
    useUploadSaved(() => void mutate());

    const removeFile = (file: ExternalAssessmentFile) => {
        setHidden((prev) => new Set(prev).add(file.id));
        const restore = () =>
            setHidden((prev) => {
                const next = new Set(prev);
                next.delete(file.id);
                return next;
            });
        triggerUndoToast({
            message: t('nis2External.removed', { name: file.originalName }),
            undoMessage: t('nis2External.undo'),
            action: async () => {
                const res = await fetch(apiUrl(`${path}/files/${file.id}`), { method: 'DELETE' });
                if (!res.ok) {
                    const body = await res.json().catch(() => null);
                    throw new Error(apiErrorMessage(body, t('nis2External.removeFailed')));
                }
                await mutate();
                restore();
            },
            undoAction: restore,
            onError: (err) => {
                restore();
                toast.error(err instanceof Error ? err.message : t('nis2External.removeFailed'));
            },
        });
    };

    const rereadFile = useCallback(
        async (file: ExternalAssessmentFile) => {
            setRereading((prev) => new Set(prev).add(file.id));
            try {
                const res = await fetch(apiUrl(`${path}/files/${file.id}/read`), { method: 'POST' });
                if (!res.ok) {
                    const body = await res.json().catch(() => null);
                    toast.error(apiErrorMessage(body, t('nis2External.rereadFailed')));
                }
                await mutate();
            } finally {
                setRereading((prev) => {
                    const next = new Set(prev);
                    next.delete(file.id);
                    return next;
                });
            }
        },
        [apiUrl, path, mutate, toast, t],
    );

    // Rebuilt each render: the row actions read the current state.
    const columns = createColumns<ExternalAssessmentFile>([
        {
            id: 'name',
            header: t('nis2External.colFile'),
            cell: ({ row }) => (
                <span className="break-all text-content-default" data-testid={`nis2-external-file-${row.original.id}`}>
                    {row.original.originalName}
                </span>
            ),
        },
        {
            id: 'status',
            header: t('nis2External.colReading'),
            cell: ({ row }) => (
                <div className="space-y-tight">
                    <StatusBadge variant={STATUS_VARIANT[row.original.status]}>
                        {t(`nis2External.fileStatus.${row.original.status}`)}
                    </StatusBadge>
                    {row.original.statusReason ? (
                        <p className="text-xs text-content-muted">{reasonText(row.original.statusReason)}</p>
                    ) : null}
                </div>
            ),
        },
        {
            id: 'passages',
            header: t('nis2External.colPassages'),
            cell: ({ row }) => (
                <span className="text-content-muted">
                    {row.original.status === 'READY' ? row.original.chunkCount : '—'}
                </span>
            ),
        },
        {
            id: 'size',
            header: t('nis2External.colSize'),
            cell: ({ row }) => (
                <span className="whitespace-nowrap text-content-muted">{formatBytes(row.original.sizeBytes, locale)}</span>
            ),
        },
        {
            id: 'added',
            header: t('nis2External.colAdded'),
            cell: ({ row }) => (
                <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>
            ),
        },
        ...(mayWrite
            ? [
                  {
                      id: 'actions',
                      header: '',
                      cell: ({ row }: { row: { original: ExternalAssessmentFile } }) => (
                          <div className="flex flex-wrap justify-end gap-tight">
                              {isRereadable(row.original.status) ? (
                                  <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => void rereadFile(row.original)}
                                      disabled={rereading.has(row.original.id)}
                                      data-testid={`nis2-external-reread-${row.original.id}`}
                                  >
                                      {t('nis2External.reread')}
                                  </Button>
                              ) : null}
                              <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => removeFile(row.original)}
                                  data-testid={`nis2-external-remove-${row.original.id}`}
                              >
                                  {t('nis2External.remove')}
                              </Button>
                          </div>
                      ),
                  },
              ]
            : []),
    ]);

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[
                { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                { label: t('nav.nis2Gap'), href: `/t/${tenantSlug}/audits/nis2-gap` },
                { label: t('nis2External.crumb'), href: `/t/${tenantSlug}/audits/nis2-gap/external` },
                { label: data?.title ?? t('nis2External.detailTitle') },
            ]}
            title={data?.title ?? t('nis2External.detailTitle')}
            meta={
                data ? (
                    <MetaStrip
                        items={[
                            {
                                kind: 'status',
                                label: t('nis2External.colStatus'),
                                value: collecting ? t('nis2External.statusDraft') : data.status,
                                variant: collecting ? 'info' : 'neutral',
                            },
                            { kind: 'metric', label: t('nis2External.colFiles'), value: files.length },
                            { kind: 'metric', label: t('nis2External.metaRead'), value: readyCount },
                            { label: t('nis2External.colCreated'), value: formatDate(data.createdAt) },
                        ]}
                    />
                ) : undefined
            }
            loading={isLoading || (!data && !error)}
            error={
                error
                    ? {
                          message: extractMutationError(error, t('nis2External.loadFailed')),
                          onRetry: () => void mutate(),
                      }
                    : null
            }
            id="nis2-external-detail"
            tabs={[
                { key: 'evidence', label: t('nis2External.tabEvidence'), count: files.length },
                { key: 'evaluation', label: t('nis2External.tabEvaluation') },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            {data && tab === 'evaluation' ? (
                <ExternalEvaluationPanel assessmentId={assessmentId} canRun={canRun} readyCount={readyCount} />
            ) : null}
            {data && tab === 'evidence' ? (
                <div className="space-y-section" data-testid="nis2-external-detail">
                    <InlineNotice variant="info">{t('nis2External.detailAbout')}</InlineNotice>
                    {mayWrite ? (
                        <FileDropzone
                            id="nis2-external-dropzone"
                            inputId="nis2-external-file-input"
                            data-testid="nis2-external-dropzone"
                            accept={EXTERNAL_ASSESSMENT_ACCEPT}
                            maxFileSizeMB={null}
                            multiple
                            onUpload={onUpload}
                            onAllSettled={() => void mutate()}
                            title={t('nis2External.dropTitle')}
                            hint={t('nis2External.dropHint')}
                        />
                    ) : null}
                    {archives.length > 0 ? (
                        <ArchiveList archives={archives} reasonText={reasonText} />
                    ) : null}
                    {unpackingCount > 0 ? (
                        <p className="text-sm text-content-muted" data-testid="nis2-external-unpacking">
                            {t('nis2External.archive.unpackingCount', { count: unpackingCount })}
                        </p>
                    ) : null}
                    {readingCount > 0 ? (
                        <p className="text-sm text-content-muted" data-testid="nis2-external-reading">
                            {t('nis2External.readingCount', { count: readingCount })}
                        </p>
                    ) : null}
                    {files.length === 0 ? (
                        <InlineEmptyState
                            title={t('nis2External.filesEmptyTitle')}
                            description={mayWrite ? t('nis2External.filesEmptyDesc') : t('nis2External.filesEmptyDescReader')}
                        />
                    ) : (
                        <DataTable
                            data-testid="nis2-external-files-table"
                            data={files}
                            columns={columns}
                            getRowId={(f) => f.id}
                            selectionEnabled={false}
                            resourceName={(plural) =>
                                plural ? t('nis2External.fileResourcePlural') : t('nis2External.fileResourceSingular')
                            }
                        />
                    )}
                </div>
            ) : null}
        </EntityDetailLayout>
    );
}

/**
 * Each ZIP uploaded into the assessment: unpacking, or what it held. A file
 * that was not taken is named with its reason, so a document missing from the
 * table below is never a mystery.
 */
function ArchiveList({
    archives,
    reasonText,
}: {
    archives: readonly ExternalAssessmentArchive[];
    reasonText: (code: string) => string;
}) {
    const t = useTranslations('audits');
    return (
        <section className="space-y-default" aria-labelledby="nis2-external-archives-heading" data-testid="nis2-external-archives">
            <Heading level={2} id="nis2-external-archives-heading">
                {t('nis2External.archive.heading')}
            </Heading>
            <ul className="space-y-compact">
                {archives.map((a) => {
                    const notTaken = a.entries.filter((e) => e.outcome !== 'ADDED');
                    return (
                        <ShadedRow
                            as="li"
                            key={a.id}
                            className="space-y-tight"
                            data-testid={`nis2-external-archive-${a.id}`}
                        >
                            <div className="flex flex-wrap items-center gap-tight">
                                <span className="break-all text-content-default">{a.originalName}</span>
                                <StatusBadge variant={ARCHIVE_VARIANT[a.status]}>
                                    {t(`nis2External.archive.status.${a.status}`)}
                                </StatusBadge>
                            </div>
                            {a.status === 'PENDING' ? <UnpackingProgress archive={a} /> : (
                                <p className="text-sm text-content-muted">
                                    {t('nis2External.archive.counts', {
                                        added: a.addedCount,
                                        duplicates: a.duplicateCount,
                                        refused: a.refusedCount,
                                    })}
                                </p>
                            )}
                            {a.statusReason ? (
                                <p className="text-sm text-content-muted">{reasonText(a.statusReason)}</p>
                            ) : null}
                            {notTaken.length > 0 ? (
                                <details className="text-sm">
                                    <summary className="cursor-pointer text-content-muted">
                                        {t('nis2External.archive.refusedList', { count: notTaken.length })}
                                    </summary>
                                    <ul className="mt-2 space-y-tight">
                                        {notTaken.map((e, i) => (
                                            <li key={`${e.name}-${i}`} className="break-all">
                                                <span className="text-content-default">{e.name}</span>
                                                <span className="text-content-muted">
                                                    {' — '}
                                                    {e.outcome === 'DUPLICATE'
                                                        ? t('nis2External.archive.entryDuplicate')
                                                        : reasonText(e.code ?? 'unknown')}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                </details>
                            ) : null}
                        </ShadedRow>
                    );
                })}
            </ul>
        </section>
    );
}

/** How many of the archive's files were looked at, once its list of files was read. */
function UnpackingProgress({ archive: { originalName, progress, waitsForRoom } }: { archive: ExternalAssessmentArchive }) {
    const t = useTranslations('audits');
    return (
        <>
            {progress ? (
                <>
                    <ProgressBar
                        size="sm"
                        value={progress.done}
                        max={progress.total}
                        variant={waitsForRoom ? 'warning' : 'brand'}
                        aria-label={t('nis2External.archive.progressOf', { name: originalName })}
                    />
                    <p className="text-sm text-content-muted">{t('nis2External.archive.progress', progress)}</p>
                </>
            ) : null}
            {waitsForRoom ? <p className="text-sm text-content-warning">{t('nis2External.archive.waitsForRoom')}</p> : null}
        </>
    );
}
