'use client';

/**
 * Find and replace across one audit's request titles and descriptions
 * (Infleqt Audit 4Up; owner decisions 164-167).
 *
 * Type the text and its replacement, then preview: the server lists every
 * request the text occurs in, what its title and description become, and why
 * a request would be left as it is (not one of yours, no longer editable, a
 * title that would be empty or too long). Untick any you want left alone and
 * apply. The apply names each request with the fingerprint its preview gave,
 * so a request changed since is skipped rather than changed blind. Changing
 * the text or the options after a preview asks for a new one.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { useEnterSubmit } from '@/components/ui/hooks';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    FIND_MAX_LENGTH,
    REPLACE_APPLY_MAX,
    REPLACEMENT_MAX_LENGTH,
    type ReplaceField,
    type ReplaceSkipReason,
} from '@/lib/audit-evidence-requests/find-replace';

import { EVIDENCE_REQUESTS_ENDPOINT, STATUS_VARIANT, refusalMessage, useRequestStatusLabel, type RequestStatus } from './request-types';

/** One request the text occurs in, as the preview route answers it. */
export interface ReplaceMatchRow {
    id: string;
    label: string;
    status: RequestStatus;
    title: string;
    titleAfter: string | null;
    titleMatches: number;
    descriptionMatches: number;
    descriptionExcerpt: { before: string; after: string } | null;
    fingerprint: string;
    skip: ReplaceSkipReason | null;
}

export interface ReplacePreviewPayload {
    matches: ReplaceMatchRow[];
    changeable: number;
    occurrences: number;
}

export interface ReplaceResultPayload {
    changed: number;
    changedIds: string[];
    skipped: Array<{ id: string; label: string; title: string; reason: ReplaceSkipReason }>;
}

/** The requests an apply sends: the changeable ones not unticked, with their preview fingerprints. */
export function chosenReplacements(
    matches: readonly ReplaceMatchRow[],
    unticked: ReadonlySet<string>,
): Array<{ id: string; fingerprint: string }> {
    return matches
        .filter((m) => m.skip === null && !unticked.has(m.id))
        .map((m) => ({ id: m.id, fingerprint: m.fingerprint }));
}

export function FindReplaceModal({
    open,
    setOpen,
    auditId,
    onReplaced,
}: {
    open: boolean;
    setOpen: (open: boolean) => void;
    auditId: string;
    onReplaced: () => void;
}) {
    const t = useTranslations('audits');
    const statusLabel = useRequestStatusLabel();
    const apiUrl = useTenantApiUrl();

    const [find, setFind] = useState('');
    const [replacement, setReplacement] = useState('');
    const [matchCase, setMatchCase] = useState(false);
    const [inTitles, setInTitles] = useState(true);
    const [inDescriptions, setInDescriptions] = useState(true);
    const [preview, setPreview] = useState<ReplacePreviewPayload | null>(null);
    const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
    const [result, setResult] = useState<ReplaceResultPayload | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!open) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setFind('');
        setReplacement('');
        setMatchCase(false);
        setInTitles(true);
        setInDescriptions(true);
        setPreview(null);
        setUnticked(new Set());
        setResult(null);
        setError('');
    }, [open]);

    const fields = useMemo<ReplaceField[]>(
        () => [...(inTitles ? (['title'] as const) : []), ...(inDescriptions ? (['description'] as const) : [])],
        [inTitles, inDescriptions],
    );
    const chosen = useMemo(() => (preview ? chosenReplacements(preview.matches, unticked) : []), [preview, unticked]);
    const tooMany = chosen.length > REPLACE_APPLY_MAX;
    const mayPreview = find.length > 0 && fields.length > 0 && !busy;

    /** Any change to what is searched for makes the preview stale: ask for a new one. */
    function edited<T>(set: (v: T) => void) {
        return (v: T) => {
            set(v);
            setPreview(null);
            setUnticked(new Set());
            setError('');
        };
    }

    function toggle(id: string, on: boolean) {
        const next = new Set(unticked);
        if (on) next.delete(id);
        else next.add(id);
        setUnticked(next);
    }

    async function post<T>(path: string, body: unknown): Promise<T | null> {
        setBusy(true);
        setError('');
        try {
            const res = await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/${path}`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                setError(await refusalMessage(res, t('evidenceRequests.findReplace.failed')));
                return null;
            }
            return (await res.json()) as T;
        } catch {
            setError(t('evidenceRequests.findReplace.failed'));
            return null;
        } finally {
            setBusy(false);
        }
    }

    async function runPreview() {
        if (!mayPreview) return;
        const answer = await post<ReplacePreviewPayload>('find-replace/preview', { auditId, find, replacement, matchCase, fields });
        if (answer) {
            setPreview(answer);
            setUnticked(new Set());
        }
    }

    async function apply() {
        if (chosen.length === 0 || tooMany || busy) return;
        const answer = await post<ReplaceResultPayload>('find-replace', {
            auditId,
            find,
            replacement,
            matchCase,
            fields,
            requests: chosen,
        });
        if (answer) {
            setResult(answer);
            onReplaced();
        }
    }

    // Enter in the Find field previews, as the button does.
    const { handleKeyDown: handleFindEnter } = useEnterSubmit({ modifier: 'always', onSubmit: () => void runPreview() });
    /** One primary action, by step: Preview, then Replace, then Done. */
    const step: 'preview' | 'apply' | 'done' = result ? 'done' : preview && preview.changeable > 0 ? 'apply' : 'preview';
    const stepLabel =
        step === 'done'
            ? t('evidenceRequests.findReplace.done')
            : step === 'apply'
              ? t('evidenceRequests.findReplace.apply', { count: chosen.length })
              : t('evidenceRequests.findReplace.preview');
    const stepDisabled = step === 'apply' ? chosen.length === 0 || tooMany || busy : step === 'preview' ? !mayPreview : false;

    const skipText = (reason: ReplaceSkipReason) => t(`evidenceRequests.findReplace.skip.${reason}`);

    return (
        <Modal
            showModal={open}
            setShowModal={(v) => {
                if (!v && !busy) setOpen(false);
            }}
            size="lg"
            title={t('evidenceRequests.findReplace.title')}
            description={t('evidenceRequests.findReplace.description')}
            preventDefaultClose={busy}
        >
            <Modal.Header title={t('evidenceRequests.findReplace.title')} description={t('evidenceRequests.findReplace.description')} />
            <Modal.Body>
                {error && (
                    <div
                        className="mb-4 rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                        id="find-replace-error"
                        role="alert"
                    >
                        {error}
                    </div>
                )}
                {result ? (
                    <div className="space-y-default text-sm" id="find-replace-result">
                        <p id="find-replace-changed">{t('evidenceRequests.findReplace.changed', { count: result.changed })}</p>
                        {result.skipped.length > 0 && (
                            <div id="find-replace-skipped">
                                <p className="font-medium">
                                    {t('evidenceRequests.findReplace.skippedHeading', { count: result.skipped.length })}
                                </p>
                                <ul className="list-disc pl-5 text-content-muted wrap-anywhere">
                                    {result.skipped.map((s) => (
                                        <li key={s.id}>
                                            {s.label} · {s.title} — {skipText(s.reason)}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="space-y-default">
                        <FormField label={t('evidenceRequests.findReplace.find')} required>
                            <Input
                                id="find-replace-find"
                                value={find}
                                maxLength={FIND_MAX_LENGTH}
                                autoComplete="off"
                                onChange={(e) => edited(setFind)(e.target.value)}
                                onKeyDown={handleFindEnter}
                            />
                        </FormField>
                        <FormField label={t('evidenceRequests.findReplace.replacement')}>
                            <Input
                                id="find-replace-replacement"
                                value={replacement}
                                maxLength={REPLACEMENT_MAX_LENGTH}
                                autoComplete="off"
                                onChange={(e) => edited(setReplacement)(e.target.value)}
                            />
                        </FormField>
                        <div className="flex flex-wrap gap-x-default gap-y-compact text-sm">
                            <label className="flex items-center gap-compact" htmlFor="find-replace-titles">
                                <Checkbox
                                    id="find-replace-titles"
                                    size="sm"
                                    checked={inTitles}
                                    onCheckedChange={(v) => edited(setInTitles)(v === true)}
                                />
                                {t('evidenceRequests.findReplace.inTitles')}
                            </label>
                            <label className="flex items-center gap-compact" htmlFor="find-replace-descriptions">
                                <Checkbox
                                    id="find-replace-descriptions"
                                    size="sm"
                                    checked={inDescriptions}
                                    onCheckedChange={(v) => edited(setInDescriptions)(v === true)}
                                />
                                {t('evidenceRequests.findReplace.inDescriptions')}
                            </label>
                            <label className="flex items-center gap-compact" htmlFor="find-replace-case">
                                <Switch id="find-replace-case" checked={matchCase} onCheckedChange={edited(setMatchCase)} />
                                {t('evidenceRequests.findReplace.matchCase')}
                            </label>
                        </div>
                        {preview &&
                            (preview.matches.length === 0 ? (
                                <p className="text-sm text-content-muted" id="find-replace-none">
                                    {t('evidenceRequests.findReplace.none')}
                                </p>
                            ) : (
                                <div>
                                    <p className="mb-2 text-sm" id="find-replace-summary">
                                        {t('evidenceRequests.findReplace.summary', {
                                            requests: preview.changeable,
                                            occurrences: preview.occurrences,
                                        })}
                                    </p>
                                    <ul className="max-h-96 space-y-compact overflow-y-auto" id="find-replace-list">
                                        {preview.matches.map((m) => (
                                            <ShadedRow as="li" key={m.id} padding="sm" className="text-sm">
                                                <label className="flex flex-wrap items-start gap-compact" htmlFor={`find-replace-pick-${m.id}`}>
                                                    <Checkbox
                                                        id={`find-replace-pick-${m.id}`}
                                                        size="sm"
                                                        disabled={m.skip !== null}
                                                        checked={m.skip === null && !unticked.has(m.id)}
                                                        onCheckedChange={(v) => toggle(m.id, v === true)}
                                                    />
                                                    <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                                                        <span className="block font-medium text-content-default">
                                                            {m.label} · {m.title}
                                                        </span>
                                                        {m.titleAfter !== null && (
                                                            <span className="block text-content-muted">
                                                                {t('evidenceRequests.findReplace.titleBecomes', { title: m.titleAfter })}
                                                            </span>
                                                        )}
                                                        {m.descriptionExcerpt && (
                                                            <span className="block text-content-muted">
                                                                <span className="block line-through">{m.descriptionExcerpt.before}</span>
                                                                <span className="block">{m.descriptionExcerpt.after}</span>
                                                            </span>
                                                        )}
                                                        {m.skip !== null && (
                                                            <span className="block text-content-warning" id={`find-replace-skip-${m.id}`}>
                                                                {skipText(m.skip)}
                                                            </span>
                                                        )}
                                                    </span>
                                                    {/* Under the text on a phone, which leaves the text the row. */}
                                                    <span className="max-md:basis-full max-md:pl-7">
                                                        <StatusBadge variant={STATUS_VARIANT[m.status]}>{statusLabel(m.status)}</StatusBadge>
                                                    </span>
                                                </label>
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                    {tooMany && (
                                        <p className="mt-2 text-sm text-content-warning" id="find-replace-too-many">
                                            {t('evidenceRequests.findReplace.tooMany', { max: REPLACE_APPLY_MAX })}
                                        </p>
                                    )}
                                </div>
                            ))}
                    </div>
                )}
            </Modal.Body>
            <Modal.Actions>
                {!result && (
                    <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={busy} id="find-replace-cancel">
                        {t('evidenceRequests.form.cancel')}
                    </Button>
                )}
                <Button
                    variant="primary"
                    size="sm"
                    onClick={() => (step === 'done' ? setOpen(false) : step === 'apply' ? void apply() : void runPreview())}
                    disabled={stepDisabled}
                    loading={busy}
                    id={`find-replace-${step}`}
                >
                    {stepLabel}
                </Button>
            </Modal.Actions>
        </Modal>
    );
}
