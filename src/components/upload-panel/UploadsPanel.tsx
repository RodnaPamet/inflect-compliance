'use client';

/**
 * The files being sent in pieces: how far each one is, what stopped it, and
 * what the person can do about it.
 *
 * It sits in a corner of the shell and takes no focus when it opens. Only what
 * changes for the person is read out (a file saved, a file that needs them),
 * never the percentage as it moves.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { Heading } from '@/components/ui/typography';
import { ProgressBar } from '@/components/ui/progress-bar';
import { formatBytes } from '@/lib/format-bytes';
import {
    cancelUpload,
    dismissUpload,
    pauseUpload,
    resumeUpload,
    subscribeUploads,
    tryUploadNow,
    uploadViews,
    type TransferView,
} from '@/lib/upload/upload-queue';
import { MAX_UPLOAD_FILE_MB } from '@/lib/upload-size';

const NONE: readonly TransferView[] = [];
type T = ReturnType<typeof useTranslations<'uploads'>>;

const percentOf = (view: TransferView) => Math.min(100, Math.floor((view.sentBytes / Math.max(view.sizeBytes, 1)) * 100));

/** The sentence under a file: the server's own words first, then ours. */
function wordsFor(view: TransferView, t: T): string {
    if (view.message) return view.message;
    if (view.problem) return t(`problem.${view.problem}`, { mb: MAX_UPLOAD_FILE_MB });
    if (view.phase === 'saved' && view.result === 'DUPLICATE') return t('duplicate');
    return t(`phase.${view.phase}`);
}

/** "12.0 MB/s, about 4 minutes left", once there is enough to say it from. */
function paceOf(view: TransferView, t: T, locale: string): string | null {
    if (!view.bytesPerSecond) return null;
    const minutes = Math.round((view.sizeBytes - view.sentBytes) / view.bytesPerSecond / 60);
    const left = minutes < 1
        ? t('left.moment')
        : minutes < 60
            ? t('left.minutes', { count: minutes })
            : t('left.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
    return t('pace', { speed: formatBytes(Math.round(view.bytesPerSecond), locale), left });
}

/** What is read out: the ends, and whatever waits for the person. */
function worthSaying(view: TransferView): boolean {
    return view.phase === 'finishing' || view.phase === 'saved' || view.phase === 'failed' || view.problem !== null || view.message !== null;
}

export function UploadsPanel() {
    const t = useTranslations('uploads');
    const views = useSyncExternalStore(subscribeUploads, uploadViews, () => NONE);
    const [open, setOpen] = useState(true);
    const said = useRef<HTMLParagraphElement>(null);
    const lastWords = useRef(new Map<string, string>());
    const heading = useRef<HTMLHeadingElement>(null);

    useEffect(() => {
        for (const view of views) {
            const words = worthSaying(view) ? t('announce', { name: view.fileName, words: wordsFor(view, t) }) : '';
            if (lastWords.current.get(view.id) === words) continue;
            lastWords.current.set(view.id, words);
            if (words && said.current) said.current.textContent = words;
        }
    }, [views, t]);

    if (views.length === 0) return null;
    const size = views.reduce((sum, view) => sum + view.sizeBytes, 0);
    const sent = views.reduce((sum, view) => sum + view.sentBytes, 0);

    return (
        <section
            aria-labelledby="uploads-panel-title"
            data-testid="uploads-panel"
            className="no-print fixed inset-x-0 bottom-0 z-[35] border-t border-border-default bg-bg-elevated shadow-lg md:inset-x-auto md:bottom-20 md:right-4 md:w-96 md:rounded-lg md:border"
            style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
            <div className="flex items-center gap-compact px-4 py-2">
                <Heading
                    level={3}
                    as="h2"
                    id="uploads-panel-title"
                    ref={heading}
                    tabIndex={-1}
                    className="flex-1 focus:outline-none"
                >
                    {t('title')}
                    {/* One open row already says it. */}
                    {open && views.length === 1 ? null : (
                        <span className="ml-2 font-normal tabular-nums text-content-muted">
                            {t('percent', { percent: Math.floor((sent / Math.max(size, 1)) * 100) })}
                        </span>
                    )}
                </Heading>
                <Button
                    variant="ghost"
                    size="sm"
                    icon={open ? <ChevronDown className="size-4" aria-hidden /> : <ChevronUp className="size-4" aria-hidden />}
                    aria-label={t(open ? 'collapse' : 'expand')}
                    aria-expanded={open}
                    aria-controls="uploads-panel-list"
                    onClick={() => setOpen(!open)}
                />
            </div>
            <ul id="uploads-panel-list" hidden={!open} className="max-h-[40vh] divide-y divide-border-subtle overflow-y-auto border-t border-border-subtle">
                {views.map((view) => (
                    <UploadRow key={view.id} view={view} t={t} onGone={() => heading.current?.focus()} />
                ))}
            </ul>
            <p role="status" ref={said} className="sr-only" data-testid="uploads-said" />
        </section>
    );
}

function RowButton(props: { children: string; 'aria-label': string; onClick: () => void }) {
    return <Button variant="secondary" size="sm" {...props} />;
}

function UploadRow({ view, t, onGone }: { view: TransferView; t: T; onGone: () => void }) {
    const locale = useLocale();
    const toast = useToast();
    const picker = useRef<HTMLInputElement>(null);
    const [asking, setAsking] = useState(false);
    const { id, fileName, phase } = view;
    const ended = phase === 'saved' || phase === 'failed';
    const bad = phase === 'failed' || view.problem !== null || view.message !== null;
    const act = (label: string) => ({ children: label, 'aria-label': t('actionOn', { action: label, name: fileName }) });

    return (
        <li className="space-y-tight px-4 py-3" data-testid="upload-row" data-phase={phase}>
            <div className="flex items-baseline justify-between gap-compact text-sm">
                <span className="line-clamp-2 min-w-0 text-content-emphasis [overflow-wrap:anywhere]">{fileName}</span>
                <span className="shrink-0 text-xs tabular-nums text-content-muted">
                    {ended || phase === 'finishing'
                        ? formatBytes(view.sizeBytes, locale)
                        : t('sentOf', { sent: formatBytes(view.sentBytes, locale), size: formatBytes(view.sizeBytes, locale) })}
                </span>
            </div>
            {ended ? null : (
                <ProgressBar
                    size="sm"
                    value={percentOf(view)}
                    indeterminate={phase === 'finishing'}
                    showValue={phase !== 'finishing'}
                    variant={bad ? 'warning' : 'brand'}
                    aria-label={t('progressOf', { name: fileName })}
                />
            )}
            <p className={`text-xs ${phase === 'saved' ? 'text-content-success' : bad ? 'text-content-error' : 'text-content-muted'}`}>
                {(phase === 'sending' && paceOf(view, t, locale)) || wordsFor(view, t)}
            </p>
            {phase === 'finishing' || phase === 'elsewhere' ? null : (
                <div className="flex flex-wrap gap-tight">
                    {phase === 'sending' ? <RowButton {...act(t('action.pause'))} onClick={() => pauseUpload(id)} /> : null}
                    {phase === 'waiting' ? <RowButton {...act(t('action.tryNow'))} onClick={() => tryUploadNow(id)} /> : null}
                    {phase === 'paused' ? <RowButton {...act(t('action.resume'))} onClick={() => resumeUpload(id)} /> : null}
                    {phase === 'needs-file' ? (
                        <>
                            <RowButton {...act(t('action.chooseFile'))} onClick={() => picker.current?.click()} />
                            <input
                                ref={picker}
                                type="file"
                                className="sr-only"
                                tabIndex={-1}
                                aria-hidden
                                data-testid="upload-file-again"
                                onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (file) resumeUpload(id, file);
                                }}
                            />
                        </>
                    ) : null}
                    {ended
                        ? <RowButton {...act(t('action.dismiss'))} onClick={() => { dismissUpload(id); onGone(); }} />
                        : <RowButton {...act(t('action.cancel'))} onClick={() => setAsking(true)} />}
                </div>
            )}
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="danger"
                title={t('discard.title')}
                description={t('discard.body', { name: fileName })}
                confirmLabel={t('discard.confirm')}
                cancelLabel={t('discard.keep')}
                onConfirm={async () => {
                    try {
                        await cancelUpload(id);
                    } catch (err) {
                        toast.error(t('discard.failed'));
                        throw err;
                    }
                }}
            />
        </li>
    );
}
