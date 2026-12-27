'use client';

/**
 * How the person's ZIP imports stand: the list in the import form, and the
 * notice above the evidence table.
 *
 * An import is the server's, not the form's. It goes on when the form or the
 * page is closed, and one sent in pieces only begins once its last piece has
 * arrived, so every import is found by asking for the person's own.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ProgressBar } from '@/components/ui/progress-bar';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CACHE_KEYS } from '@/lib/swr-keys';
import type { EntryLeftOut, EvidenceImportListed, EvidenceImportView } from '@/lib/upload/archive-import';
import { useUploadSaved } from '@/lib/upload/use-upload-saved';

const POLL_MS = 3000;
/** It looks for room every five minutes, so its page need not ask every three seconds. */
const POLL_WAITING_FOR_ROOM_MS = 30_000;

const isUnderWay = (one: EvidenceImportListed) => one.state === 'waiting' || one.state === 'active';

/** The person's imports that are not over, and the last ones that ended in the last two days. */
interface ListedImports { imports: EvidenceImportListed[]; endedCut?: boolean }

function useEvidenceImports() {
    return useTenantSWR<ListedImports>(CACHE_KEYS.evidence.imports(), {
        // The default would swallow every other poll.
        dedupingInterval: POLL_MS - 1000,
        refreshInterval: (latest?: ListedImports) => {
            const underWay = (latest?.imports ?? []).filter(isUnderWay);
            if (underWay.length === 0) return 0;
            return underWay.every((one) => one.waitsForRoom) ? POLL_WAITING_FOR_ROOM_MS : POLL_MS;
        },
    });
}

/**
 * Above the evidence table: an import is under way, or one has ended while
 * this page was open. `onEnded` lets the page read its list again.
 */
export function EvidenceImportNotice({ onShow, onEnded }: { onShow: () => void; onEnded: () => void }) {
    const t = useTranslations('evidence.bulkImport');
    const { data, mutate } = useEvidenceImports();
    /** The ended ones this page knows of. Null until the first answer, whose ended ones are no news. */
    const known = useRef<Set<string> | null>(null);
    const [ended, setEnded] = useState<EvidenceImportListed | null>(null);
    const imports = data?.imports;

    // An archive sent in pieces becomes an import once it has arrived.
    useUploadSaved(({ purpose }) => {
        if (purpose === 'EVIDENCE_ARCHIVE') void mutate();
    });

    useEffect(() => {
        if (!imports) return;
        const over = imports.filter((one) => !isUnderWay(one));
        const news = known.current ? over.filter((one) => !known.current!.has(one.jobId)) : [];
        known.current = new Set(over.map((one) => one.jobId));
        if (news.length === 0) return;
        setEnded(news[0]);
        onEnded();
    }, [imports, onEnded]);

    const underWay = (imports ?? []).filter(isUnderWay).length;
    const show = (
        <Button variant="secondary" size="xs" onClick={onShow} id="evidence-imports-show">
            {t('show')}
        </Button>
    );
    if (underWay > 0) {
        return (
            <InlineNotice variant="info" data-testid="evidence-import-notice">
                <span className="flex flex-wrap items-center gap-tight">{t('underWay', { count: underWay })} {show}</span>
            </InlineNotice>
        );
    }
    if (!ended) return null;
    const leftOut = leftOutOf(ended);
    return (
        <InlineNotice
            variant={ended.failure ? 'error' : leftOut > 0 || ended.result?.details.extracted === 0 ? 'warning' : 'success'}
            onDismiss={() => setEnded(null)}
            data-testid="evidence-import-notice"
        >
            <span className="flex flex-wrap items-center gap-tight [overflow-wrap:anywhere]">
                {ended.failure
                    ? t('endedFailed', { name: ended.fileName, reason: ended.failure.message })
                    : t('endedDone', { name: ended.fileName, imported: t('imported', { count: ended.result?.details.extracted ?? 0 }) })}
                {leftOut > 0 ? ` ${t('leftOut', { count: leftOut })}.` : null}
                {' '}
                {show}
            </span>
        </InlineNotice>
    );
}

const leftOutOf = ({ result }: EvidenceImportListed) => (result ? result.details.skipped + result.details.errored : 0);

/** In the import form: each import, how far it is, and which files it left out and why. */
export function EvidenceImportList() {
    const t = useTranslations('evidence.bulkImport');
    const { data, error, mutate } = useEvidenceImports();
    if (!error && !data?.imports.length) return null;
    return (
        <section className="mt-default space-y-compact" aria-labelledby="evidence-imports-heading" data-testid="evidence-imports">
            <Heading level={3} id="evidence-imports-heading">{t('importsHeading')}</Heading>
            {error ? (
                <InlineNotice variant="error">
                    <span className="flex flex-wrap items-center gap-tight">
                        {t('listFailed')}
                        <Button variant="secondary" size="xs" onClick={() => void mutate()}>{t('tryAgain')}</Button>
                    </span>
                </InlineNotice>
            ) : null}
            <ul className="space-y-compact">
                {(data?.imports ?? []).map((one) => <ImportRow key={one.jobId} one={one} />)}
            </ul>
            {data?.endedCut ? <p className="text-sm text-content-muted">{t('olderNotListed')}</p> : null}
        </section>
    );
}

const STATE_VARIANT: Record<EvidenceImportListed['state'], StatusBadgeVariant> = {
    waiting: 'neutral',
    active: 'info',
    completed: 'success',
    failed: 'error',
};

function ImportRow({ one }: { one: EvidenceImportListed }) {
    const t = useTranslations('evidence.bulkImport');
    const { progress, result } = one;
    const done = progress ? progress.extracted + progress.skipped + progress.errored : 0;
    const nothing = one.state === 'completed' && result?.details.extracted === 0;
    const leftOut = leftOutOf(one);
    return (
        <ShadedRow as="li" className="space-y-tight" data-testid={`evidence-import-${one.jobId}`} data-state={one.state}>
            <div className="flex flex-wrap items-center gap-tight">
                <span className="min-w-0 text-content-default [overflow-wrap:anywhere]">{one.fileName}</span>
                <StatusBadge variant={nothing ? 'warning' : STATE_VARIANT[one.state]}>{t(`states.${one.state}`)}</StatusBadge>
            </div>
            {isUnderWay(one) && (progress || one.state === 'active') ? (
                <ProgressBar
                    size="sm"
                    value={done}
                    max={progress?.totalEntries}
                    indeterminate={!progress}
                    variant={one.waitsForRoom ? 'warning' : 'brand'}
                    aria-label={t('progressOf', { name: one.fileName })}
                />
            ) : null}
            <p className="text-sm text-content-muted">
                {result
                    ? t('imported', { count: result.details.extracted })
                    : progress
                        ? t('progressLine', { done, total: progress.totalEntries, imported: progress.extracted, leftOut: progress.skipped + progress.errored })
                        : one.state === 'active' ? t('reading') : null}
            </p>
            {one.waitsForRoom ? <p className="text-sm text-content-warning">{t('waitsForRoom')}</p> : null}
            {one.failure ? <p className="text-sm text-content-error">{one.failure.message}</p> : null}
            {leftOut > 0 ? <FilesLeftOut importId={one.jobId} count={leftOut} /> : null}
        </ShadedRow>
    );
}

/** A name for each reason: a new one does not compile until both languages say it. */
const REASONS: Record<EntryLeftOut, true> = {
    'unsafe-path': true,
    'not-a-file': true,
    encrypted: true,
    'unknown-compression': true,
    'zip-bomb-ratio': true,
    'nested-archive': true,
    'extension-not-allowed': true,
    empty: true,
    'duplicate-name': true,
    damaged: true,
    infected: true,
    'not-saved': true,
    'no-room-in-target': true,
};

/** The files are asked for only when the person opens the list: there may be hundreds. */
function FilesLeftOut({ importId, count }: { importId: string; count: number }) {
    const t = useTranslations('evidence.bulkImport');
    const [open, setOpen] = useState(false);
    const { data, error } = useTenantSWR<EvidenceImportView>(open ? CACHE_KEYS.evidence.import(importId) : null);
    const files = data?.result?.details.skipReasons;
    return (
        <details className="text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer text-content-muted">{t('leftOut', { count })}</summary>
            {files ? (
                <>
                    <ul className="mt-2 max-h-60 space-y-tight overflow-y-auto" tabIndex={0} aria-label={t('leftOut', { count })}>
                        {files.map((file, i) => (
                            <li key={`${i}-${file.path}`} className="text-content-muted [overflow-wrap:anywhere]">
                                {t('leftOutFile', {
                                    path: file.path,
                                    // A page left open over a release may not know a new one.
                                    reason: t(`leftOutReasons.${Object.hasOwn(REASONS, file.reason) ? file.reason : 'other'}`),
                                })}
                            </li>
                        ))}
                    </ul>
                    {files.length < count ? <p className="mt-2 text-content-muted">{t('leftOutFirst', { shown: files.length, count })}</p> : null}
                </>
            ) : (
                <p className="mt-2 text-content-muted" role="status">{t(error ? 'leftOutFailed' : 'leftOutLoading')}</p>
            )}
        </details>
    );
}
