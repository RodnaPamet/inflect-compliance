'use client';

/**
 * Give one agent its starting facts (agent memory, D-MEM-12;
 * `docs/agent-memory-design.md`): choose the agent and the kind, write one fact
 * a line, read what the server says about each, confirm.
 *
 * The preview and the confirm are the server's (`…/memories/starting-facts`).
 * This decides nothing about a fact: it counts the lines, and sends back the
 * accepted texts and the version the preview was read against. When something
 * moved since, the server answers with a new preview and adds nothing; it is
 * shown, and the person confirms again.
 *
 * Facts are rendered as React text, never as markdown or HTML. A chosen file is
 * read in the browser and never uploaded.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { AgentMemoryCategory } from '@/lib/agentic/memory/categories';
import {
    parseFactLines,
    STARTING_FACT_MAX_CHARS,
    STARTING_FACTS_MAX,
    type StartingFactPreview,
    type StartingFactsPreview,
    type StartingFactsTarget,
} from '@/lib/agentic/memory/starting-facts';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    changedPreviewOf,
    defaultFactKind,
    MEMORY_KIND_LABEL_KEY,
    STARTING_FACT_REASON_KEY,
    STARTING_FACTS_FILE_MAX_BYTES,
    startingFactsPath,
    STATUS_LABEL_KEY,
} from './memory-ui';

/** The longest line the server reads at all; a shorter one it refuses by its own reason. */
const LINE_MAX_CHARS = STARTING_FACT_MAX_CHARS * 4;

/** A second click of a double click on Back lands on Cancel, which took its place. */
const CANCEL_IGNORED_AFTER_BACK_MS = 700;

type Accepted = Extract<StartingFactPreview, { outcome: 'ACCEPTED' }>;
type Refused = Extract<StartingFactPreview, { outcome: 'REFUSED' }>;

/** A server's answer, or null when none came back. */
async function post(url: string, body: unknown): Promise<{ ok: boolean; status: number; body: unknown } | null> {
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
    } catch {
        return null;
    }
}

/** Whether an answer to a confirm leaves open if the facts were added: one cut short, or a gateway's. */
function saysNothing({ ok, status, body }: { ok: boolean; status: number; body: unknown }): boolean {
    if (ok) return body === null;
    return [502, 503, 504].includes(status) || (status >= 500 && apiErrorMessage(body, '') === '');
}

export function StartingFactsDialog({
    memoryEnabled,
    targets,
    truncated,
    initialAgentId,
    onClose,
    onAdded,
}: {
    /** The owner's switch for the workspace. Off, nothing can be added. */
    memoryEnabled: boolean;
    targets: readonly StartingFactsTarget[];
    /** More agents could be given facts than `targets` lists. */
    truncated: boolean;
    /** The agent whose sheet is open, chosen when it can be given facts. */
    initialAgentId: string | null;
    onClose: () => void;
    /** The server answered that the facts are there. */
    onAdded: () => void;
}) {
    const t = useTranslations('agents');
    const tCommon = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [agentId, setAgentId] = useState(initialAgentId);
    /** The kind the person chose; another agent may not keep it. */
    const [chosenKind, setChosenKind] = useState<AgentMemoryCategory | null>(null);
    const [text, setText] = useState('');
    /** A new picker for each file, so the same one, corrected, can be chosen again. */
    const [filePicks, setFilePicks] = useState(0);
    const [fileError, setFileError] = useState<string | null>(null);
    const [preview, setPreview] = useState<StartingFactsPreview | null>(null);
    const [changed, setChanged] = useState(false);
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState<'preview' | 'add' | null>(null);
    const [error, setError] = useState<string | null>(null);

    /** The newest request; an answer to an older one, or after closing, is dropped. */
    const newest = useRef(0);
    useEffect(
        () => () => {
            newest.current += 1;
        },
        [],
    );
    /** The step changed under the reader: move focus, and the scroll, to its first line. */
    const summaryRef = useRef<HTMLParagraphElement>(null);
    const factsRef = useRef<HTMLTextAreaElement>(null);
    const wasReviewing = useRef(false);
    useEffect(() => {
        if (preview) summaryRef.current?.focus();
        else if (wasReviewing.current) factsRef.current?.focus();
        wasReviewing.current = preview !== null;
    }, [preview]);
    const fileRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (filePicks > 0) fileRef.current?.querySelector('button')?.focus();
    }, [filePicks]);
    const wentBackAt = useRef(0);

    const target = targets.find((a) => a.agentId === agentId) ?? null;
    const name = target?.name ?? '';
    const kind =
        target === null
            ? null
            : chosenKind !== null && target.categories.includes(chosenKind)
              ? chosenKind
              : defaultFactKind(target.categories);
    const lines = useMemo(() => parseFactLines(text), [text]);
    const longLine = lines.findIndex((line) => line.length > LINE_MAX_CHARS);
    const listError =
        lines.length > STARTING_FACTS_MAX
            ? t('memory.startingFacts.tooMany', { count: lines.length, max: STARTING_FACTS_MAX })
            : longLine !== -1
              ? t('memory.startingFacts.lineTooLong', { line: longLine + 1, chars: STARTING_FACT_MAX_CHARS })
              : undefined;
    const canPreview = target !== null && kind !== null && lines.length > 0 && listError === undefined && busy === null;

    const accepted = preview?.facts.filter((f): f is Accepted => f.outcome === 'ACCEPTED') ?? [];
    const refused = preview?.facts.filter((f): f is Refused => f.outcome === 'REFUSED') ?? [];
    const canAdd = preview !== null && accepted.length > 0 && preview.fits && confirmed && busy === null;

    const agentOptions = targets.map((a) => {
        const status = a.status === 'ACTIVE' ? undefined : STATUS_LABEL_KEY[a.status];
        return { value: a.agentId, label: status ? `${a.name} (${t(status)})` : a.name };
    });
    const kindOptions = (target?.categories ?? []).map((c) => ({ value: c, label: t(MEMORY_KIND_LABEL_KEY[c]) }));

    const openFile = async (file: File | null) => {
        setFileError(null);
        if (!file) return;
        setFilePicks((n) => n + 1);
        if (file.size > STARTING_FACTS_FILE_MAX_BYTES) {
            setFileError(t('memory.startingFacts.fileTooLarge'));
            return;
        }
        try {
            // `fatal`: another encoding is said, never read as wrong letters.
            const read = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
            // Added to what is there, so nothing typed is lost.
            setText((prev) => (prev.trim() === '' ? read : `${prev.replace(/\s+$/, '')}\n${read}`));
        } catch {
            setFileError(t('memory.startingFacts.fileUnreadable'));
        }
    };

    const showPreview = (next: StartingFactsPreview, afterChange: boolean) => {
        setPreview(next);
        setChanged(afterChange);
        setConfirmed(false);
    };

    const askPreview = async () => {
        if (!canPreview || target === null || kind === null) return;
        const mine = ++newest.current;
        setBusy('preview');
        setError(null);
        const res = await post(apiUrl(`${startingFactsPath(target.agentId)}/preview`), {
            category: kind,
            facts: lines.map((line) => ({ text: line })),
        });
        if (mine !== newest.current) return;
        setBusy(null);
        if (res?.ok && res.body) showPreview(res.body as StartingFactsPreview, false);
        else setError(apiErrorMessage(res?.body, t('memory.startingFacts.previewFailed')));
    };

    const add = async () => {
        if (!canAdd || preview === null) return;
        const mine = ++newest.current;
        setBusy('add');
        setError(null);
        const res = await post(apiUrl(startingFactsPath(preview.agentId)), {
            category: preview.category,
            profileVersion: preview.profileVersion,
            peopleConfirmed: true,
            facts: accepted.map((f) => ({ text: f.text })),
        });
        if (mine !== newest.current) return;
        setBusy(null);
        if (res === null || saysNothing(res)) {
            setError(t('memory.startingFacts.unanswered'));
            return;
        }
        if (!res.ok) {
            const moved = changedPreviewOf(res.status, res.body);
            if (moved) showPreview(moved, true);
            else setError(apiErrorMessage(res.body, t('memory.startingFacts.addFailed')));
            return;
        }
        const { added, alreadyHeld } = res.body as { added: number; alreadyHeld: number };
        if (added === 0) {
            toast.success(t('memory.startingFacts.nothingNewToast', { name }));
        } else {
            toast.success(
                t('memory.startingFacts.addedToast', { count: added, name }),
                alreadyHeld > 0 ? { description: t('memory.startingFacts.alreadyKnown', { count: alreadyHeld }) } : undefined,
            );
        }
        onAdded();
    };

    const back = () => {
        wentBackAt.current = Date.now();
        setPreview(null);
        setChanged(false);
        setConfirmed(false);
        setError(null);
    };

    const cancel = () => {
        if (Date.now() - wentBackAt.current > CANCEL_IGNORED_AFTER_BACK_MS) onClose();
    };

    const title = t('memory.startingFacts.title');
    const description = t('memory.startingFacts.description');
    const unavailable = !memoryEnabled ? 'off' : targets.length === 0 ? 'targetsEmpty' : null;
    const errorNotice = error && (
        <InlineNotice variant="error" icon={null} data-testid="starting-facts-error">
            {error}
        </InlineNotice>
    );

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next) onClose();
            }}
            // The answer says whether the facts were added.
            preventDefaultClose={busy === 'add'}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            {unavailable !== null ? (
                <>
                    <Modal.Body>
                        <InlineNotice
                            variant="info"
                            icon={null}
                            title={t(unavailable === 'off' ? 'memory.startingFacts.offTitle' : 'memory.startingFacts.targetsEmptyTitle')}
                            data-testid="starting-facts-unavailable"
                        >
                            {t(unavailable === 'off' ? 'memory.startingFacts.off' : 'memory.startingFacts.targetsEmpty')}
                        </InlineNotice>
                    </Modal.Body>
                    <Modal.Footer>
                        <Button type="button" variant="secondary" onClick={onClose} text={tCommon('close')} />
                    </Modal.Footer>
                </>
            ) : preview === null ? (
                <Modal.Body>
                    <div className="space-y-default" data-testid="starting-facts-write">
                        {truncated && (
                            <InlineNotice variant="warning" icon={null}>
                                {t('memory.startingFacts.targetsTruncated')}
                            </InlineNotice>
                        )}
                        <FormField label={t('memory.startingFacts.agent')} required>
                            <Combobox
                                id="starting-facts-agent"
                                options={agentOptions}
                                selected={agentOptions.find((o) => o.value === target?.agentId) ?? null}
                                setSelected={(o) => setAgentId(o?.value ?? null)}
                                placeholder={t('memory.startingFacts.agentPlaceholder')}
                                searchPlaceholder={t('memory.startingFacts.agentSearch')}
                                disabled={busy !== null}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        {target !== null && (
                            <FormField
                                label={t('memory.startingFacts.kind')}
                                description={t('memory.startingFacts.kindHint')}
                                required
                            >
                                <Combobox
                                    hideSearch
                                    id="starting-facts-kind"
                                    options={kindOptions}
                                    selected={kindOptions.find((o) => o.value === kind) ?? null}
                                    setSelected={(o) => setChosenKind((o?.value as AgentMemoryCategory | undefined) ?? null)}
                                    disabled={busy !== null}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                        )}
                        <section className="space-y-tight" aria-labelledby="starting-facts-help">
                            <Heading level={3} id="starting-facts-help">
                                {t('memory.startingFacts.helpTitle')}
                            </Heading>
                            <ul className="list-disc space-y-tight pl-5 text-sm text-content-muted">
                                <li>{t('memory.startingFacts.helpStatements')}</li>
                                <li>{t('memory.startingFacts.helpShared')}</li>
                                <li>{t('memory.startingFacts.helpPeople')}</li>
                            </ul>
                        </section>
                        <div ref={fileRef}>
                            <FormField
                                label={t('memory.startingFacts.file')}
                                description={t('memory.startingFacts.fileHint')}
                                error={fileError ?? undefined}
                            >
                                <FilePicker
                                    key={filePicks}
                                    inputId="starting-facts-file"
                                    accept=".txt,text/plain"
                                    onFileChange={(file) => void openFile(file)}
                                    disabled={busy !== null}
                                />
                            </FormField>
                        </div>
                        <FormField
                            label={t('memory.startingFacts.facts')}
                            description={t('memory.startingFacts.count', {
                                count: lines.length,
                                max: STARTING_FACTS_MAX,
                                chars: STARTING_FACT_MAX_CHARS,
                            })}
                            error={listError}
                            required
                        >
                            <Textarea
                                ref={factsRef}
                                id="starting-facts-text"
                                rows={8}
                                value={text}
                                disabled={busy !== null}
                                placeholder={t('memory.startingFacts.factsPlaceholder')}
                                onChange={(e) => setText(e.target.value)}
                            />
                        </FormField>
                        {errorNotice}
                    </div>
                </Modal.Body>
            ) : (
                <Modal.Body>
                    <div className="space-y-default" data-testid="starting-facts-review">
                        {changed && (
                            <InlineNotice variant="warning" icon={null} data-testid="starting-facts-changed">
                                {t('memory.startingFacts.changed')}
                            </InlineNotice>
                        )}
                        <div className="space-y-tight">
                            <p
                                ref={summaryRef}
                                tabIndex={-1}
                                className="break-words text-sm font-medium text-content-emphasis outline-none"
                                data-testid="starting-facts-summary"
                            >
                                {accepted.length === 0
                                    ? t('memory.startingFacts.summaryNone', { name })
                                    : t('memory.startingFacts.summaryAccepted', { count: accepted.length, name })}{' '}
                                {accepted.length > 0 &&
                                    refused.length > 0 &&
                                    t('memory.startingFacts.summaryRefused', { count: refused.length })}
                            </p>
                            <p className="text-sm text-content-muted" data-testid="starting-facts-kind-chosen">
                                {t('memory.startingFacts.kind')}: {t(MEMORY_KIND_LABEL_KEY[preview.category])}
                            </p>
                            <p className="text-sm text-content-muted">
                                {t('memory.startingFacts.room', { free: preview.free })}{' '}
                                {accepted.length > 0 &&
                                    t('memory.startingFacts.keptUntil', { date: formatDate(preview.expiresAt) })}
                            </p>
                        </div>
                        {(accepted.length === 0 || !preview.fits) && (
                            <InlineNotice variant="warning" icon={null} data-testid="starting-facts-blocked">
                                {accepted.length === 0
                                    ? t('memory.startingFacts.nothingAccepted')
                                    : t('memory.startingFacts.doesNotFit')}
                            </InlineNotice>
                        )}
                        {accepted.length > 0 && (
                            <section className="space-y-tight" aria-labelledby="starting-facts-accepted-title">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <Heading level={3} id="starting-facts-accepted-title">
                                        {t('memory.startingFacts.acceptedTitle')}
                                    </Heading>
                                    <StatusBadge variant="success" size="sm">
                                        {accepted.length}
                                    </StatusBadge>
                                </div>
                                <ul className="space-y-tight" data-testid="starting-facts-accepted">
                                    {accepted.map((f, i) => (
                                        <ShadedRow as="li" key={i} className="space-y-tight">
                                            <p className="break-words text-sm text-content-default">{f.text}</p>
                                            {f.namesMember && (
                                                <p className="text-xs text-content-muted">
                                                    {t('memory.sheet.about')}: {f.memberName ?? t('memory.sheet.unnamedMember')}
                                                </p>
                                            )}
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </section>
                        )}
                        {refused.length > 0 && (
                            <section className="space-y-tight" aria-labelledby="starting-facts-refused-title">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <Heading level={3} id="starting-facts-refused-title">
                                        {t('memory.startingFacts.refusedTitle')}
                                    </Heading>
                                    <StatusBadge variant="warning" size="sm">
                                        {refused.length}
                                    </StatusBadge>
                                </div>
                                <ul className="space-y-tight" data-testid="starting-facts-refused">
                                    {refused.map((f, i) => (
                                        <ShadedRow as="li" key={i} className="space-y-tight">
                                            <p className="break-words text-sm text-content-default">
                                                {f.text || t('memory.startingFacts.emptyLine')}
                                            </p>
                                            <p className="text-xs text-content-warning">{t(STARTING_FACT_REASON_KEY[f.reason])}</p>
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </section>
                        )}
                        {accepted.length > 0 && preview.fits && (
                            <label className="flex items-start gap-tight text-sm text-content-default pointer-coarse:min-h-11">
                                <Checkbox
                                    id="starting-facts-people"
                                    checked={confirmed}
                                    disabled={busy !== null}
                                    onCheckedChange={(next) => setConfirmed(next === true)}
                                />
                                <span className="min-w-0">{t('memory.startingFacts.peopleConfirm')}</span>
                            </label>
                        )}
                        {errorNotice}
                    </div>
                </Modal.Body>
            )}
            {unavailable === null && (
                <Modal.Footer>
                    <Button
                        // Two buttons, not one that changes: a held or repeated key must not press both.
                        key={preview === null ? 'cancel' : 'back'}
                        type="button"
                        variant="ghost"
                        id={preview === null ? 'starting-facts-cancel' : 'starting-facts-back'}
                        disabled={busy === 'add'}
                        onClick={preview === null ? cancel : back}
                        text={preview === null ? tCommon('cancel') : t('memory.startingFacts.back')}
                    />
                    <Button
                        type="button"
                        variant="primary"
                        id={preview === null ? 'starting-facts-preview' : 'starting-facts-add'}
                        disabled={preview === null ? !canPreview : !canAdd}
                        loading={busy !== null}
                        onClick={() => void (preview === null ? askPreview() : add())}
                        text={
                            preview === null
                                ? t('memory.startingFacts.preview')
                                : t('memory.startingFacts.add', { count: accepted.length })
                        }
                    />
                </Modal.Footer>
            )}
        </Modal>
    );
}
