'use client';

/**
 * The steps of an import: a ZIP file, its folders, what will be sent, the
 * sending, the result. The ZIP stays in this browser. Only the ticked notes are
 * read out of it, and only they are sent.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { ProgressBar } from '@/components/ui/progress-bar';
import { Heading } from '@/components/ui/typography';
import { apiErrorMessage } from '@/lib/api-error';
import { formatBytes } from '@/lib/format-bytes';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks';
import { cleanNoteText, NOTES_VAULT_MAX_BYTES, NOTES_VAULT_MAX_FOLDERS, NOTES_VAULT_MAX_NOTES } from '@/lib/knowledge/notes-vault';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { CancelImport } from './CancelImport';
import { FolderTree } from './FolderTree';
import { Lines, NoteLists, type LeftOutNote } from './NoteLists';
import {
    folderOf,
    foldersToName,
    folderTree,
    inTooManyFolders,
    largestFolders,
    notesIn,
    outerFolder,
    retick,
    sentFolders,
    tooManyFolders,
    type Ticked,
} from './notes-vault-import';
import { browserSender, LEFT_OUT_KEY, ZIP_PROBLEM_KEY } from './notes-vault-ui';
import { listZip, NotesZipError, readZipNote, type ZipFile } from './read-notes-zip';
import { ask, detailOf, sendAndFinish, type ImportRun, type NoteToSend, type Refusal, type Sender } from './send-notes';

interface OpenedZip {
    readonly file: File;
    readonly files: readonly ZipFile[];
    readonly outer: ReturnType<typeof outerFolder>;
}

interface CheckedNotes {
    /** `bytes` is the size of the text the vault would keep. */
    readonly toSend: readonly (NoteToSend & { readonly bytes: number })[];
    readonly notSent: readonly LeftOutNote[];
}

type Step =
    | { readonly at: 'choose'; readonly problem?: keyof typeof ZIP_PROBLEM_KEY }
    | { readonly at: 'opening' }
    | { readonly at: 'folders' }
    | { readonly at: 'checking'; readonly done: number; readonly of: number }
    | { readonly at: 'review'; readonly checked: CheckedNotes }
    | { readonly at: 'sending'; readonly sent: number }
    | { readonly at: 'removal'; readonly removing: number; readonly staying: number }
    | { readonly at: 'stopped'; readonly refusal: Refusal }
    | { readonly at: 'done'; readonly kept: number };

const TITLE_KEY = {
    choose: 'notesVault.choose.title',
    opening: 'notesVault.choose.title',
    folders: 'notesVault.folders.title',
    checking: 'notesVault.folders.title',
    review: 'notesVault.review.title',
    sending: 'notesVault.sending.title',
    removal: 'notesVault.removal.title',
    stopped: 'notesVault.stopped.title',
    done: 'notesVault.result.title',
} as const satisfies Record<Step['at'], string>;

const LIMIT_KEYS = [
    'notesVault.limits.sentWhole',
    'notesVault.limits.passwords',
    'notesVault.limits.instructions',
    'notesVault.limits.personalData',
    'notesVault.limits.provider',
    'notesVault.limits.readers',
] as const;

/** The person confirmed a cancel, so nothing more is sent, whether or not the cancel succeeds. */
const PAUSED: Refusal = { reason: 'PAUSED', body: null, again: true };

export function ImportFlow({
    heldNotes,
    onRunning,
    onChanged,
}: {
    /** Notes the vault holds before this import. */
    readonly heldNotes: number;
    /** The import this page runs now, or null. */
    readonly onRunning: (importId: string | null) => void;
    /** What the vault holds has changed. */
    readonly onChanged: (sentence: string | null) => Promise<void>;
}) {
    const t = useTranslations('admin');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [waiting, setWaiting] = useState(false);
    const sender = useMemo<Sender>(() => {
        const { post, wait } = browserSender(apiUrl);
        return {
            post,
            wait: async (ms, signal) => {
                setWaiting(true);
                await wait(ms, signal);
                setWaiting(false);
            },
        };
    }, [apiUrl]);
    const size = (bytes: number) => formatBytes(bytes, locale);

    const [step, setStep] = useState<Step>({ at: 'choose' });
    const [zip, setZip] = useState<OpenedZip | null>(null);
    const [outerOff, setOuterOff] = useState(false);
    const [ticked, setTicked] = useState<Ticked>(new Set<string>());
    const [notSent, setNotSent] = useState<readonly LeftOutNote[]>([]);
    const [agreed, setAgreed] = useState(false);
    const [typed, setTyped] = useState('');
    const [starting, setStarting] = useState(false);
    const [startError, setStartError] = useState<string | null>(null);
    const [run, setRun] = useState<ImportRun | null>(null);

    /** The work under way in this step. Ending it drops whatever it would still answer. */
    const work = useRef(new AbortController());
    const newWork = (): AbortSignal => {
        work.current.abort();
        work.current = new AbortController();
        return work.current.signal;
    };
    useEffect(() => () => work.current.abort(), []);

    // The step changed under the reader: move focus, and the scroll, to it.
    const section = useRef<HTMLDivElement>(null);
    const shown = useRef<Step['at']>('choose');
    useEffect(() => {
        if (shown.current !== step.at) section.current?.focus();
        shown.current = step.at;
    }, [step.at]);

    const unfinished = run !== null && (step.at === 'sending' || step.at === 'removal' || step.at === 'stopped');
    useUnsavedChangesWarning(unfinished);
    useUnsavedNavigationGuard(unfinished, t('notesVault.sending.leave'));

    const { notes, leftOut } = useMemo(
        () => notesIn(zip?.files ?? [], outerOff && zip?.outer ? zip.outer.name : null),
        [zip, outerOff],
    );
    const main = useMemo(() => folderTree(notes.map((note) => note.path)), [notes]);
    const chosen = useMemo(() => notes.filter((note) => ticked.has(folderOf(note.path))), [notes, ticked]);
    const folders = useMemo(() => foldersToName(main, ticked), [main, ticked]);

    const reset = (next: Step = { at: 'choose' }) => {
        newWork();
        setZip(null);
        setTicked(new Set());
        setNotSent([]);
        setRun(null);
        onRunning(null);
        setStep(next);
    };

    const open = async (file: File | null) => {
        if (file === null) return;
        const signal = newWork();
        setStep({ at: 'opening' });
        try {
            const files = await listZip(file);
            if (signal.aborted) return;
            const names = files.map((f) => f.name);
            const outer = outerFolder(names);
            if (!names.some((name) => /\.md$/i.test(name))) return setStep({ at: 'choose', problem: 'NO_NOTES' });
            if (inTooManyFolders(names)) return setStep({ at: 'choose', problem: 'TOO_MANY_FOLDERS' });
            setZip({ file, files, outer });
            setOuterOff(outer?.isVault ?? false);
            setTicked(new Set());
            setStep({ at: 'folders' });
        } catch (e) {
            if (!signal.aborted) setStep({ at: 'choose', problem: e instanceof NotesZipError ? e.problem : 'GONE' });
        }
    };

    const check = async (from: OpenedZip) => {
        const signal = newWork();
        const toSend: (NoteToSend & { bytes: number })[] = [];
        const unread: LeftOutNote[] = [];
        for (const [i, { path, file }] of chosen.entries()) {
            if (i % 25 === 0) setStep({ at: 'checking', done: i, of: chosen.length });
            try {
                const read = await readZipNote(from.file, file);
                if (signal.aborted) return;
                if ('problem' in read) unread.push({ path, reason: read.problem });
                else toSend.push({ path, text: read.text, bytes: new TextEncoder().encode(cleanNoteText(read.text)).length });
            } catch {
                if (!signal.aborted) reset({ at: 'choose', problem: 'GONE' });
                return;
            }
        }
        setNotSent(unread);
        setAgreed(false);
        setStartError(null);
        setStep({ at: 'review', checked: { toSend, notSent: unread } });
    };

    const send = async (importRun: ImportRun, confirmRemoval?: number) => {
        const signal = newWork();
        setTyped('');
        setStep({ at: 'sending', sent: importRun.sent });
        const outcome = await sendAndFinish(importRun, sender, signal, (sent) => setStep({ at: 'sending', sent }), confirmRemoval);
        if (outcome === null) return;
        if (outcome.ok) {
            setStep({ at: 'done', kept: outcome.body.notes });
        } else if (outcome.reason === 'NOTES_WOULD_BE_LOST') {
            const removing = Number(detailOf(outcome.body, 'removing'));
            return setStep({ at: 'removal', removing, staying: Number(detailOf(outcome.body, 'staying')) });
        } else {
            setStep({ at: 'stopped', refusal: outcome });
            if (outcome.reason !== 'IMPORT_REPLACED') return;
        }
        onRunning(null);
        void onChanged(null);
    };

    const start = async (toSend: readonly NoteToSend[]) => {
        const signal = newWork();
        setStarting(true);
        setStartError(null);
        const outcome = await ask<{ importId: string }>(sender, '/import', { folders, expectedNotes: toSend.length }, signal);
        if (outcome === null) return;
        setStarting(false);
        if (!outcome.ok) {
            if (outcome.reason === 'SIGNED_OUT') return setStartError(t('notesVault.signedOut'));
            const failed = t('notesVault.review.startFailed');
            setStartError(outcome.again ? failed : apiErrorMessage(outcome.body, failed));
            // No answer may still mean it was opened: then the page offers to cancel it.
            if (outcome.again) void onChanged(null);
            return;
        }
        const importRun: ImportRun = {
            importId: outcome.body.importId,
            notes: toSend.map(({ path, text }) => ({ path, text })),
            sent: 0,
            answers: new Map(),
        };
        setRun(importRun);
        onRunning(importRun.importId);
        // An import that was left open is gone now.
        void onChanged(null);
        await send(importRun);
    };

    const stoppedBecause = ({ reason, body, again }: Refusal): string => {
        if (reason === 'PAUSED') return t('notesVault.stopped.paused');
        if (reason === 'SIGNED_OUT') return t('notesVault.signedOut');
        if (reason === 'NOTES_CHECK_UNAVAILABLE') return t('notesVault.stopped.checkUnavailable');
        return again ? t('notesVault.stopped.unanswered') : apiErrorMessage(body, t('notesVault.stopped.refused'));
    };

    const largest = (of: readonly { path: string; bytes: number }[], by: 'count' | 'bytes') => (
        <ul className="list-disc pl-5">
            {largestFolders(of, by).map((folder) => (
                <li key={folder.path} className="wrap-anywhere">
                    {folder.path || t('notesVault.mainFolder')}: {t('notesVault.countAndSize', { count: folder.count, size: size(folder.bytes) })}
                </li>
            ))}
        </ul>
    );

    const waitingLine = waiting && (
        <p className="text-sm text-content-muted" role="status" data-testid="notes-waiting">
            {t('notesVault.sending.waiting')}
        </p>
    );

    let body: ReactNode;
    switch (step.at) {
        case 'choose':
        case 'opening':
            body = (
                <>
                    <p className="text-sm text-content-muted">{t('notesVault.choose.intro')}</p>
                    <FormField
                        label={t('notesVault.choose.file')}
                        description={t('notesVault.choose.hint')}
                        error={step.at === 'choose' && step.problem ? t(ZIP_PROBLEM_KEY[step.problem]) : undefined}
                    >
                        <FilePicker
                            // A new one after each file, so the same file, made again, can be chosen.
                            key={step.at}
                            inputId="notes-vault-zip"
                            accept=".zip,application/zip"
                            disabled={step.at === 'opening'}
                            onFileChange={(file) => void open(file)}
                        />
                    </FormField>
                    {step.at === 'opening' && (
                        <p className="text-sm text-content-muted" role="status">
                            {t('notesVault.choose.opening')}
                        </p>
                    )}
                </>
            );
            break;
        case 'folders': {
            const tooMany = chosen.length > NOTES_VAULT_MAX_NOTES;
            const tooWide = tooManyFolders(folders);
            const left = (['notNotes', 'hidden'] as const).filter((kind) => leftOut[kind] > 0);
            body = (
                <>
                    <p className="text-sm text-content-muted">{t('notesVault.folders.intro')}</p>
                    {zip?.outer && !zip.outer.isVault && (
                        <label className="flex items-start gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                            <Checkbox
                                id="notes-outer-folder"
                                checked={outerOff}
                                onCheckedChange={(next) => {
                                    setOuterOff(next === true);
                                    setTicked(retick(ticked, zip.outer?.name ?? '', next === true));
                                }}
                            />
                            <span className="min-w-0 wrap-anywhere">
                                {t('notesVault.folders.leaveOutOuter', { name: zip.outer.name })}{' '}
                                <span className="block text-xs text-content-muted">{t('notesVault.folders.leaveOutOuterHint')}</span>
                            </span>
                        </label>
                    )}
                    {notes.length > 0 ? (
                        <FolderTree main={main} ticked={ticked} onTicked={setTicked} />
                    ) : (
                        <InlineNotice variant="warning">{t('notesVault.folders.noneUsable')}</InlineNotice>
                    )}
                    {left.length > 0 && (
                        <div className="text-xs text-content-muted" data-testid="notes-left-out-files">
                            <p>{t('notesVault.folders.leftOut')}</p>
                            <ul className="list-disc pl-5">
                                {left.map((kind) => (
                                    <li key={kind}>{t(`notesVault.folders.${kind}`, { count: leftOut[kind] })}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {(['badNames', 'sameName'] as const).map((kind) => (
                        <Lines
                            key={kind}
                            id={`notes-${kind}`}
                            title={t(`notesVault.folders.${kind}`, { count: leftOut[kind].length })}
                            lines={leftOut[kind].map((path) => ({ path }))}
                        />
                    ))}
                    <p className="text-sm font-medium text-content-emphasis" role="status" data-testid="notes-chosen">
                        {t('notesVault.folders.chosen', { count: chosen.length })}
                    </p>
                    {tooMany && (
                        <InlineNotice variant="warning" data-testid="notes-too-many">
                            {t('notesVault.folders.tooMany', { max: NOTES_VAULT_MAX_NOTES })}
                            {largest(chosen.map((note) => ({ path: note.path, bytes: note.file.bytes })), 'count')}
                        </InlineNotice>
                    )}
                    {tooWide && (
                        <InlineNotice variant="warning" data-testid="notes-too-many-folders">
                            {t('notesVault.folders.tooManyFolders', { count: folders.length, max: NOTES_VAULT_MAX_FOLDERS })}
                        </InlineNotice>
                    )}
                    <Buttons>
                        <Button type="button" variant="secondary" onClick={() => reset()}>
                            {t('notesVault.folders.otherFile')}
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            id="notes-check"
                            disabled={chosen.length === 0 || tooMany || tooWide}
                            onClick={() => zip && void check(zip)}
                        >
                            {t('notesVault.folders.next')}
                        </Button>
                    </Buttons>
                </>
            );
            break;
        }
        case 'checking': {
            const label = t('notesVault.folders.checking', { done: step.done, count: step.of });
            body = (
                <>
                    <p className="text-sm text-content-muted">{label}</p>
                    <ProgressBar value={step.done} max={step.of} aria-label={label} />
                    <Buttons>
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                                newWork();
                                setStep({ at: 'folders' });
                            }}
                        >
                            {t('notesVault.review.back')}
                        </Button>
                    </Buttons>
                </>
            );
            break;
        }
        case 'review': {
            const { toSend, notSent: unread } = step.checked;
            const bytes = toSend.reduce((n, note) => n + note.bytes, 0);
            const tooLarge = bytes > NOTES_VAULT_MAX_BYTES;
            const possible = toSend.length > 0 && !tooLarge;
            body = (
                <>
                    <p className="text-sm text-content-default" data-testid="notes-review-summary">
                        {toSend.length === 0
                            ? t('notesVault.review.nothing')
                            : t(possible ? 'notesVault.review.summary' : 'notesVault.countAndSize', { count: toSend.length, size: size(bytes) })}
                    </p>
                    {possible && (
                        <ul className="list-disc pl-5 text-sm text-content-muted" data-testid="notes-review-folders">
                            {sentFolders(main, ticked).map(({ path, without }) => (
                                <li key={path} className="wrap-anywhere">
                                    {without.length > 0
                                        ? t('notesVault.review.without', { folder: path, folders: without.join(', ') })
                                        : path || t('notesVault.mainFolder')}
                                </li>
                            ))}
                        </ul>
                    )}
                    {tooLarge && (
                        <InlineNotice variant="warning" data-testid="notes-too-large">
                            {t('notesVault.review.tooLarge', { max: size(NOTES_VAULT_MAX_BYTES) })}
                            {largest(toSend, 'bytes')}
                        </InlineNotice>
                    )}
                    <Lines
                        id="notes-not-sent"
                        title={t('notesVault.review.notSent', { count: unread.length })}
                        lines={unread.map(({ path, reason }) => ({ path, why: t(LEFT_OUT_KEY[reason]) }))}
                    />
                    {possible && (
                        <>
                            {heldNotes > 0 && (
                                <InlineNotice variant="warning" data-testid="notes-review-removal">
                                    {t('notesVault.review.replaces')}
                                </InlineNotice>
                            )}
                            <section className="space-y-tight" aria-labelledby="notes-limits">
                                <Heading level={3} id="notes-limits">
                                    {t('notesVault.limits.title')}
                                </Heading>
                                <ul className="list-disc space-y-tight pl-5 text-sm text-content-muted">
                                    {LIMIT_KEYS.map((key) => (
                                        <li key={key}>{t(key)}</li>
                                    ))}
                                </ul>
                            </section>
                            <label className="flex items-start gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                                <Checkbox id="notes-agree" checked={agreed} disabled={starting} onCheckedChange={(next) => setAgreed(next === true)} />
                                <span className="min-w-0">{t('notesVault.limits.agree')}</span>
                            </label>
                        </>
                    )}
                    {startError !== null && (
                        <InlineNotice variant="error" data-testid="notes-start-error">
                            {startError}
                        </InlineNotice>
                    )}
                    {waitingLine}
                    <Buttons>
                        <Button type="button" variant="secondary" disabled={starting} onClick={() => setStep({ at: 'folders' })}>
                            {t('notesVault.review.back')}
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            id="notes-start"
                            disabled={!possible || !agreed}
                            loading={starting}
                            onClick={() => void start(toSend)}
                        >
                            {t('notesVault.review.start')}
                        </Button>
                    </Buttons>
                </>
            );
            break;
        }
        case 'done':
            body = (
                <>
                    <p className="text-sm text-content-default" data-testid="notes-kept">
                        {t('notesVault.result.kept', { count: step.kept })}
                    </p>
                    <NoteLists answers={[...(run?.answers.values() ?? [])]} notSent={notSent} />
                    <Buttons>
                        <Button type="button" variant="secondary" onClick={() => reset()}>
                            {t('notesVault.result.another')}
                        </Button>
                    </Buttons>
                </>
            );
            break;
        default: {
            // An import is running. One place for its buttons, so a cancel under way outlives a change of step.
            const of = run?.notes.length ?? 0;
            const replaced = step.at === 'stopped' && step.refusal.reason === 'IMPORT_REPLACED';
            const sent = step.at === 'sending' ? step.sent : (run?.sent ?? 0);
            const label = sent < of ? t('notesVault.sending.sent', { sent, count: of }) : t('notesVault.sending.finishing');
            body = (
                <>
                    {step.at === 'sending' && (
                        <>
                            <p className="text-sm text-content-default" data-testid="notes-sent">
                                {label}
                            </p>
                            <ProgressBar value={sent} max={of} aria-label={label} />
                            {waitingLine}
                            <p className="text-sm text-content-muted">{t('notesVault.sending.stay')}</p>
                        </>
                    )}
                    {step.at === 'removal' && (
                        <>
                            <InlineNotice variant="warning" data-testid="notes-removal">
                                {t('notesVault.removal.body', { removing: step.removing, staying: step.staying })}
                            </InlineNotice>
                            <FormField label={t('notesVault.removal.type', { number: String(step.removing) })} required>
                                <Input
                                    id="notes-removal-number"
                                    inputMode="numeric"
                                    autoComplete="off"
                                    value={typed}
                                    onChange={(e) => setTyped(e.target.value)}
                                />
                            </FormField>
                        </>
                    )}
                    {step.at === 'stopped' && (
                        <>
                            <InlineNotice variant="warning" data-testid="notes-stopped">
                                {stoppedBecause(step.refusal)}
                            </InlineNotice>
                            <NoteLists answers={[...(run?.answers.values() ?? [])]} notSent={notSent} />
                        </>
                    )}
                    <Buttons>
                        {replaced ? (
                            <Button type="button" variant="secondary" onClick={() => reset()}>
                                {t('notesVault.stopped.startAgain')}
                            </Button>
                        ) : (
                            run !== null && (
                                <CancelImport
                                    importId={run.importId}
                                    onBefore={() => {
                                        newWork();
                                        setStep((now) => (now.at === 'sending' ? { at: 'stopped', refusal: PAUSED } : now));
                                    }}
                                    onStopped={(sentence) => {
                                        reset();
                                        return onChanged(sentence);
                                    }}
                                />
                            )
                        )}
                        {step.at === 'stopped' && step.refusal.again && run !== null && (
                            <Button type="button" variant="secondary" id="notes-send-again" onClick={() => void send(run)}>
                                {t('notesVault.stopped.goOn')}
                            </Button>
                        )}
                        {step.at === 'removal' && run !== null && (
                            <Button
                                type="button"
                                variant="destructive"
                                id="notes-removal-confirm"
                                disabled={typed.trim() !== String(step.removing)}
                                onClick={() => void send(run, step.removing)}
                            >
                                {t('notesVault.removal.button', { count: step.removing })}
                            </Button>
                        )}
                    </Buttons>
                </>
            );
        }
    }

    return (
        <Card
            as="section"
            ref={section}
            tabIndex={-1}
            className="space-y-default outline-none"
            aria-labelledby="notes-import-title"
            data-testid="notes-import"
            data-step={step.at}
        >
            <Heading level={2} id="notes-import-title">
                {t(TITLE_KEY[step.at])}
            </Heading>
            {body}
        </Card>
    );
}

function Buttons({ children }: { readonly children: ReactNode }) {
    return <div className="flex flex-wrap items-start gap-compact">{children}</div>;
}
