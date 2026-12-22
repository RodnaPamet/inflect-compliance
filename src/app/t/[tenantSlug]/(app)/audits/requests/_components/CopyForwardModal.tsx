'use client';

/**
 * Year-on-year (Infleqt Audit 1d; owner decisions 37-40): copy a prior
 * audit's evidence requests into this audit as drafts.
 *
 * Pick the earlier audit (the most recently created other audit is chosen
 * first), untick what this year does not need (a cancelled request starts
 * unticked), and copy. The server decides what each draft keeps; the result
 * says which requests were skipped because their title is already here and
 * which drafts left out a person or a control.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { StatusBadge } from '@/components/ui/status-badge';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { unwrapCappedList, type CappedList } from '@/lib/list-backfill-cap';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import {
    EVIDENCE_REQUESTS_ENDPOINT,
    REQUEST_LIST_READ,
    STATUS_VARIANT,
    WHOLE_CHOICE,
    refusalMessage,
    useRequestStatusLabel,
    type EvidenceRequestListPayload,
} from './request-types';

interface AuditChoice {
    id: string;
    title: string;
    createdAt?: string;
}

/** What the server answers, as `EvidenceRequestCopyResult` in the usecase. */
export interface CopyForwardResult {
    created: number;
    createdIds: string[];
    skipped: Array<{ label: string; title: string; reason: 'DUPLICATE_TITLE' }>;
    adjusted: Array<{
        label: string;
        title: string;
        peopleDropped: Array<{ id: string; name: string | null }>;
        controlDropped: boolean;
        firmFieldsDropped?: string[];
    }>;
    /** Template files the copies brought along (4Uf). */
    templatesCopied?: number;
}

/** The other audits, newest first: last year's is the likeliest source. */
export function priorAuditChoices(audits: readonly AuditChoice[], auditId: string): AuditChoice[] {
    return audits
        .filter((a) => a.id !== auditId)
        .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

export function CopyForwardModal({
    open,
    setOpen,
    auditId,
    onCopied,
}: {
    open: boolean;
    setOpen: (open: boolean) => void;
    auditId: string;
    onCopied: () => void;
}) {
    const t = useTranslations('audits');
    const tTemplates = useTranslations('requestTemplates');
    const statusLabel = useRequestStatusLabel();
    const apiUrl = useTenantApiUrl();

    const auditsQuery = useTenantSWR<CappedList<AuditChoice> | AuditChoice[]>(open ? CACHE_KEYS.audits.list() : null);
    const choices = useMemo(
        () => priorAuditChoices(auditsQuery.data ? unwrapCappedList(auditsQuery.data) : [], auditId),
        [auditsQuery.data, auditId],
    );
    const [fromId, setFromId] = useState('');
    const sourceId = fromId || choices[0]?.id || '';

    const requestsQuery = useTenantSWR<EvidenceRequestListPayload>(
        open && sourceId ? `${EVIDENCE_REQUESTS_ENDPOINT}?auditId=${encodeURIComponent(sourceId)}` : null,
        REQUEST_LIST_READ,
    );
    const rows = useMemo(() => requestsQuery.data?.requests ?? [], [requestsQuery.data]);

    const [unticked, setUnticked] = useState<ReadonlySet<string> | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    // Bring each request's template files along (4Uf, decision 122): on by default.
    const [copyTemplates, setCopyTemplates] = useState(true);
    const [result, setResult] = useState<CopyForwardResult | null>(null);

    useEffect(() => {
        if (!open) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setFromId('');
        setUnticked(null);
        setError('');
        setResult(null);
    }, [open]);

    // A cancelled request starts unticked; everything else is ticked.
    const untickedSet = useMemo(
        () => unticked ?? new Set(rows.filter((r) => r.status === 'CANCELLED').map((r) => r.id)),
        [unticked, rows],
    );
    const chosen = rows.filter((r) => !untickedSet.has(r.id)).map((r) => r.id);

    const auditOptions = useMemo<ComboboxOption[]>(
        () => choices.map((a) => ({ value: a.id, label: a.title })),
        [choices],
    );

    function toggle(id: string, on: boolean) {
        const next = new Set(untickedSet);
        if (on) next.delete(id);
        else next.add(id);
        setUnticked(next);
    }

    function setAll(on: boolean) {
        setUnticked(on ? new Set() : new Set(rows.map((r) => r.id)));
    }

    async function copy() {
        if (chosen.length === 0 || busy) return;
        setBusy(true);
        setError('');
        try {
            const res = await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/copy-forward`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fromAuditId: sourceId, toAuditId: auditId, requestIds: chosen, copyTemplates }),
            });
            if (!res.ok) {
                setError(await refusalMessage(res, t('evidenceRequests.copyForward.failed')));
                return;
            }
            setResult((await res.json()) as CopyForwardResult);
            onCopied();
        } catch {
            setError(t('evidenceRequests.copyForward.failed'));
        } finally {
            setBusy(false);
        }
    }

    const personWord = t('evidenceRequests.copyForward.unnamed');

    return (
        <Modal
            showModal={open}
            setShowModal={(v) => {
                if (!v && !busy) setOpen(false);
            }}
            size="md"
            title={t('evidenceRequests.copyForward.title')}
            description={t('evidenceRequests.copyForward.description')}
            preventDefaultClose={busy}
        >
            <Modal.Header
                title={t('evidenceRequests.copyForward.title')}
                description={t('evidenceRequests.copyForward.description')}
            />
            <Modal.Body>
                {error && (
                    <div
                        className="mb-4 rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                        id="copy-forward-error"
                        role="alert"
                    >
                        {error}
                    </div>
                )}
                {result ? (
                    <div className="space-y-default text-sm" id="copy-forward-result">
                        <p id="copy-forward-created">{t('evidenceRequests.copyForward.created', { count: result.created })}</p>
                        {(result.templatesCopied ?? 0) > 0 && (
                            <p id="copy-forward-templates-copied">
                                {tTemplates('copied', { count: result.templatesCopied ?? 0 })}
                            </p>
                        )}
                        {result.skipped.length > 0 && (
                            <div id="copy-forward-skipped">
                                <p className="font-medium">
                                    {t('evidenceRequests.copyForward.skippedHeading', { count: result.skipped.length })}
                                </p>
                                <ul className="list-disc pl-5 text-content-muted wrap-anywhere">
                                    {result.skipped.map((s) => (
                                        <li key={s.label}>
                                            {s.label} · {s.title}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {result.adjusted.length > 0 && (
                            <div id="copy-forward-adjusted">
                                <p className="font-medium">{t('evidenceRequests.copyForward.adjustedHeading')}</p>
                                <ul className="list-disc pl-5 text-content-muted wrap-anywhere">
                                    {result.adjusted.map((a) => (
                                        <li key={a.label}>
                                            {a.label} · {a.title}
                                            {a.peopleDropped.length > 0 &&
                                                ` — ${t('evidenceRequests.copyForward.peopleDropped', {
                                                    names: a.peopleDropped.map((p) => p.name?.trim() || personWord).join(', '),
                                                })}`}
                                            {a.controlDropped && ` — ${t('evidenceRequests.copyForward.controlDropped')}`}
                                            {(a.firmFieldsDropped ?? []).length > 0 &&
                                                ` — ${t('evidenceRequests.copyForward.firmFieldsDropped', { names: (a.firmFieldsDropped ?? []).join(', ') })}`}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                ) : choices.length === 0 && !auditsQuery.isLoading ? (
                    <p className="text-sm text-content-muted" id="copy-forward-no-prior">
                        {t('evidenceRequests.copyForward.noPriorAudit')}
                    </p>
                ) : (
                    <div className="space-y-default">
                        <FormField label={t('evidenceRequests.copyForward.from')}>
                            <Combobox
                                id="copy-forward-from"
                                options={auditsQuery.isLoading ? undefined : auditOptions}
                                selected={auditOptions.find((o) => o.value === sourceId) ?? null}
                                setSelected={(o) => {
                                    setFromId(o?.value ?? '');
                                    setUnticked(null);
                                }}
                                matchTriggerWidth
                                forceDropdown
                                {...WHOLE_CHOICE}
                                caret
                            />
                        </FormField>
                        {sourceId && !requestsQuery.isLoading && rows.length === 0 ? (
                            <p className="text-sm text-content-muted" id="copy-forward-none">
                                {t('evidenceRequests.copyForward.noneInAudit')}
                            </p>
                        ) : (
                            rows.length > 0 && (
                                <div>
                                    <div className="mb-2 flex flex-wrap items-center justify-between gap-tight text-sm">
                                        <span id="copy-forward-count">
                                            {t('evidenceRequests.copyForward.chosen', { count: chosen.length, total: rows.length })}
                                        </span>
                                        <span className="flex gap-tight">
                                            <Button variant="ghost" size="sm" onClick={() => setAll(true)} id="copy-forward-all">
                                                {t('evidenceRequests.copyForward.all')}
                                            </Button>
                                            <Button variant="ghost" size="sm" onClick={() => setAll(false)} id="copy-forward-none-btn">
                                                {t('evidenceRequests.copyForward.clear')}
                                            </Button>
                                        </span>
                                    </div>
                                    <ul className="max-h-80 space-y-tight overflow-y-auto" id="copy-forward-list">
                                        {rows.map((r) => (
                                            <li key={r.id}>
                                                <label className="flex flex-wrap items-start gap-compact text-sm">
                                                    <Checkbox
                                                        id={`copy-forward-pick-${r.id}`}
                                                        size="sm"
                                                        checked={!untickedSet.has(r.id)}
                                                        onCheckedChange={(v) => toggle(r.id, v === true)}
                                                    />
                                                    <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                                                        {r.label} · {r.title}
                                                    </span>
                                                    {/* Under the title on a phone, which leaves the title the row. */}
                                                    <span className="max-md:basis-full max-md:pl-7">
                                                        <StatusBadge variant={STATUS_VARIANT[r.status]}>{statusLabel(r.status)}</StatusBadge>
                                                    </span>
                                                </label>
                                            </li>
                                        ))}
                                    </ul>
                                    <label
                                        className="mt-default flex items-start gap-compact text-sm"
                                        htmlFor="copy-forward-templates"
                                    >
                                        <Switch
                                            id="copy-forward-templates"
                                            checked={copyTemplates}
                                            onCheckedChange={setCopyTemplates}
                                        />
                                        <span>
                                            <span className="block text-content-default">{tTemplates('copyLabel')}</span>
                                            <span className="block text-content-muted">{tTemplates('copyHint')}</span>
                                        </span>
                                    </label>
                                    {requestsQuery.data?.truncated && (
                                        <p className="mt-2 text-sm text-content-muted" id="copy-forward-truncated">
                                            {t('evidenceRequests.copyForward.truncated', { count: rows.length })}
                                        </p>
                                    )}
                                </div>
                            )
                        )}
                    </div>
                )}
            </Modal.Body>
            <Modal.Actions>
                {!result && (
                    <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={busy} id="copy-forward-cancel">
                        {t('evidenceRequests.form.cancel')}
                    </Button>
                )}
                {/* One last action: Copy, then Done once it has copied. */}
                <Button
                    variant="primary"
                    size="sm"
                    onClick={() => (result ? setOpen(false) : void copy())}
                    disabled={!result && (chosen.length === 0 || busy)}
                    loading={busy}
                    id={result ? 'copy-forward-done' : 'copy-forward-submit'}
                >
                    {result
                        ? t('evidenceRequests.copyForward.done')
                        : t('evidenceRequests.copyForward.submit', { count: chosen.length })}
                </Button>
            </Modal.Actions>
        </Modal>
    );
}
