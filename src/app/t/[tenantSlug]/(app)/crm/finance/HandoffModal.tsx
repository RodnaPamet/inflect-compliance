'use client';

/**
 * Hand queued quotes to finance's own invoicing system (Inflect Business
 * P07.1b): choose among the queued entries, see what the server would hand
 * off and why it leaves any out, then make the handoff, one numbered batch
 * holding one instruction per accepted revision, and download its file.
 *
 * The preview is the server's: every change of selection asks the preview
 * route, so the totals and the exclusions are what the commit would write
 * now. The commit names that preview (`expectedContentHash`), and the server
 * refuses it when the queue changed since (an entry held, released or handed
 * off meanwhile): the dialog then shows the preview the refusal carries, says
 * the queue changed, and asks for another click. The list of entries is read
 * once per opening and never re-read under the person, so what they ticked is
 * what they confirm. It is read past the shared read cache, which would show
 * the last opening's list first and tick whatever joined it a moment later.
 *
 * The command id follows the selection (`handoffSelectionKey`). When no
 * answer arrives (a dropped connection, a server error) the handoff may have
 * been made, so the dialog offers "Send again", which sends the SAME body and
 * replays the first batch if there was one; a different selection is a new
 * command. Nothing is invoiced or sent from here: finance enters each
 * instruction in its own system.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMinor, newQuoteCommandId } from '../quotes/quote-ui';
import {
    changedHandoffPreviewOf,
    handoffBody,
    handoffDownloadPath,
    handoffSelectionKey,
    HANDOFF_MAX,
    HANDOFF_PREVIEW_CHANGED,
    queuedForHandoffPath,
    type HandoffBody,
    type HandoffCommitWire,
    type HandoffPreviewWire,
    type IntentWire,
} from './finance-ui';

export function HandoffModal({
    open,
    onClose,
    onDone,
}: {
    open: boolean;
    onClose: () => void;
    /** A handoff was made (or replayed): the queue reads again. */
    onDone: () => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    /** The queue as read for this opening; null until that read answers. */
    const [queued, setQueued] = useState<CrmPage<IntentWire> | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
    const [preview, setPreview] = useState<{ key: string; body: HandoffPreviewWire } | null>(null);
    const [previewFailed, setPreviewFailed] = useState(false);
    const [command, setCommand] = useState<{ key: string; id: string } | null>(null);
    const [made, setMade] = useState<HandoffCommitWire | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** The selection whose preview a refusal replaced because the queue changed. */
    const [changedKey, setChangedKey] = useState<string | null>(null);
    /** A handoff sent with no answer back: it may have been made, so only the same body is sent again. */
    const [unanswered, setUnanswered] = useState<{ key: string; body: HandoffBody } | null>(null);
    const [wasOpen, setWasOpen] = useState(false);
    const previewSeq = useRef(0);

    if (open && !wasOpen) {
        setWasOpen(true);
        setQueued(null);
        setLoadFailed(false);
        setUnchecked(new Set());
        setPreview(null);
        setPreviewFailed(false);
        setCommand(null);
        setMade(null);
        setError(null);
        setChangedKey(null);
        setUnanswered(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const rows = useMemo(() => queued?.items ?? [], [queued]);
    const chosen = useMemo(() => rows.filter((r) => !unchecked.has(r.id)).map((r) => r.id), [rows, unchecked]);
    const key = handoffSelectionKey(chosen);
    const current = preview?.key === key ? preview.body : null;
    const resend = unanswered?.key === key ? unanswered.body : null;

    // One read per opening; an answer for an earlier opening is dropped.
    useEffect(() => {
        if (!open) return;
        let live = true;
        apiGet<CrmPage<IntentWire>>(apiUrl(queuedForHandoffPath())).then(
            (page) => {
                if (live) setQueued(page);
            },
            () => {
                if (live) setLoadFailed(true);
            },
        );
        return () => {
            live = false;
        };
    }, [open, apiUrl]);

    // Ask the server what this selection would hand off; an answer for an
    // older selection, or for an earlier opening, is dropped.
    useEffect(() => {
        const seq = ++previewSeq.current;
        if (!open || made || chosen.length === 0) return;
        void crmSend<HandoffPreviewWire>(apiUrl('/crm/finance/handoffs/preview'), 'POST', { intentIds: chosen }, t('crm.finance.handoff.previewFailed')).then(
            (result) => {
                if (seq !== previewSeq.current) return;
                if (result.ok) {
                    setPreview({ key: handoffSelectionKey(chosen), body: result.body });
                    setPreviewFailed(false);
                } else {
                    setPreviewFailed(true);
                }
            },
        );
    }, [open, made, chosen, apiUrl, t]);

    const outcomeOf = useMemo(() => new Map((current?.rows ?? []).map((r) => [r.requestedId, r])), [current]);

    function toggle(id: string, checked: boolean) {
        setChangedKey(null);
        setUnchecked((prev) => {
            const next = new Set(prev);
            if (checked) next.delete(id);
            else next.add(id);
            return next;
        });
    }

    async function submit() {
        let body: HandoffBody;
        if (resend) {
            body = resend;
        } else {
            if (!current || current.instructionCount === 0) return;
            const commandId = command?.key === key ? command.id : newQuoteCommandId('crm-handoff');
            setCommand({ key, id: commandId });
            body = handoffBody(chosen, commandId, current.contentHash);
        }
        // The selection cannot change while this is out (the boxes are
        // disabled), so `key` is still the selection when it answers.
        setSaving(true);
        setError(null);
        const result = await crmSend<HandoffCommitWire>(apiUrl('/crm/finance/handoffs'), 'POST', body, t('crm.finance.handoff.failed'));
        setSaving(false);
        if (result.ok) {
            setUnanswered(null);
            setMade(result.body);
            onDone();
            return;
        }
        const changed = result.reason === HANDOFF_PREVIEW_CHANGED ? changedHandoffPreviewOf(result.details) : null;
        if (changed) {
            // Nothing was written: show what the same selection would hand off
            // now, and let the person confirm that instead.
            previewSeq.current++;
            setPreview({ key, body: changed });
            setPreviewFailed(false);
            setChangedKey(key);
            setUnanswered(null);
            return;
        }
        if (result.status === 0 || result.status >= 500) {
            setUnanswered({ key, body });
            return;
        }
        setUnanswered(null);
        setError(result.message);
    }

    const allChecked = rows.length > 0 && unchecked.size === 0;
    const title = t('crm.finance.handoff.title');
    const description = t('crm.finance.handoff.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                {made ? (
                    <div className="space-y-default" id="crm-finance-handoff-made">
                        <InlineNotice variant={made.replayed ? 'info' : 'success'} id="crm-finance-handoff-made-notice">
                            {made.replayed
                                ? t('crm.finance.handoff.replayed', { reference: made.batch.reference })
                                : t('crm.finance.handoff.made', { reference: made.batch.reference })}
                        </InlineNotice>
                        <ul className="space-y-compact text-sm" id="crm-finance-handoff-made-totals">
                            {made.batch.totals.map((total) => (
                                <li key={total.currency} className="tabular-nums">
                                    {t('crm.finance.handoff.total', {
                                        count: total.count,
                                        gross: formatQuoteMinor(total.grossMinor, total.currency, locale),
                                    })}
                                </li>
                            ))}
                        </ul>
                        <a
                            href={apiUrl(handoffDownloadPath(made.batch.id))}
                            download
                            className="inline-flex items-center gap-tight text-sm font-medium text-content-info hover:underline"
                            id="crm-finance-handoff-download"
                        >
                            <Download className="size-4" aria-hidden="true" />
                            {t('crm.finance.handoff.download', { reference: made.batch.reference })}
                        </a>
                        <p className="text-sm text-content-muted">{t('crm.finance.handoff.nextStep')}</p>
                    </div>
                ) : (
                    <div className="space-y-default">
                        {loadFailed && (
                            <InlineNotice variant="error" id="crm-finance-handoff-load-error">
                                {t('crm.finance.handoff.loadFailed')}
                            </InlineNotice>
                        )}
                        {!queued && !loadFailed && <p className="text-sm text-content-muted">{t('crm.finance.handoff.loading')}</p>}
                        {queued && rows.length === 0 && (
                            <InlineNotice variant="info" id="crm-finance-handoff-empty">
                                {t('crm.finance.handoff.empty')}
                            </InlineNotice>
                        )}
                        {rows.length > 0 && (
                            <>
                                <label className="flex items-center gap-compact text-sm font-medium text-content-default">
                                    <Checkbox
                                        id="crm-finance-handoff-all"
                                        size="sm"
                                        checked={allChecked ? true : unchecked.size === rows.length ? false : 'indeterminate'}
                                        disabled={saving}
                                        onCheckedChange={(v) => {
                                            setChangedKey(null);
                                            setUnchecked(v === true ? new Set() : new Set(rows.map((r) => r.id)));
                                        }}
                                    />
                                    {t('crm.finance.handoff.selectAll', { count: rows.length })}
                                </label>
                                {queued?.nextCursor && (
                                    <p className="text-xs text-content-muted" id="crm-finance-handoff-capped">
                                        {t('crm.finance.handoff.capped', { max: HANDOFF_MAX })}
                                    </p>
                                )}
                                <ol className="space-y-compact" id="crm-finance-handoff-rows">
                                    {rows.map((r) => {
                                        const planned = outcomeOf.get(r.id);
                                        const checked = !unchecked.has(r.id);
                                        return (
                                            <ShadedRow as="li" key={r.id} className="flex flex-wrap items-center gap-compact text-sm">
                                                <label className="flex min-w-0 flex-1 items-center gap-compact">
                                                    <Checkbox
                                                        id={`crm-finance-handoff-row-${r.id}`}
                                                        size="sm"
                                                        checked={checked}
                                                        disabled={saving}
                                                        onCheckedChange={(v) => toggle(r.id, v === true)}
                                                    />
                                                    <span className="min-w-0">
                                                        <span className="block font-medium text-content-default">
                                                            {t('crm.finance.reference', { reference: r.quoteReference, revision: r.revisionNumber })}
                                                        </span>
                                                        <span className="block truncate text-xs text-content-muted">{r.buyerName}</span>
                                                    </span>
                                                </label>
                                                <span className="whitespace-nowrap tabular-nums text-content-default">
                                                    {formatQuoteMinor(r.grossMinor, r.currency, locale)}
                                                </span>
                                                {checked && planned?.exclusion && (
                                                    <StatusBadge variant="warning" size="sm">
                                                        {t(`crm.finance.handoff.exclusion.${planned.exclusion.code}`)}
                                                    </StatusBadge>
                                                )}
                                            </ShadedRow>
                                        );
                                    })}
                                </ol>
                                <section aria-labelledby="crm-finance-handoff-summary-title" className="space-y-compact" id="crm-finance-handoff-summary">
                                    <p id="crm-finance-handoff-summary-title" className="text-sm font-medium text-content-default">
                                        {t('crm.finance.handoff.summaryTitle')}
                                    </p>
                                    {chosen.length === 0 && <p className="text-sm text-content-muted">{t('crm.finance.handoff.noneChosen')}</p>}
                                    {chosen.length > 0 && !current && !previewFailed && (
                                        <p className="text-sm text-content-muted">{t('crm.finance.handoff.previewing')}</p>
                                    )}
                                    {chosen.length > 0 && previewFailed && !current && (
                                        <p className="text-sm text-content-error" role="alert">
                                            {t('crm.finance.handoff.previewFailed')}
                                        </p>
                                    )}
                                    {current && changedKey === key && (
                                        <InlineNotice variant="warning" id="crm-finance-handoff-changed">
                                            {t('crm.finance.handoff.changed')}
                                        </InlineNotice>
                                    )}
                                    {current && current.instructionCount === 0 && (
                                        <InlineNotice variant="warning" id="crm-finance-handoff-nothing">
                                            {t('crm.finance.handoff.nothingIncluded')}
                                        </InlineNotice>
                                    )}
                                    {current && current.instructionCount > 0 && (
                                        <ul className="space-y-tight text-sm tabular-nums">
                                            {current.totals.map((total) => (
                                                <li key={total.currency}>
                                                    {t('crm.finance.handoff.total', {
                                                        count: total.count,
                                                        gross: formatQuoteMinor(total.grossMinor, total.currency, locale),
                                                    })}
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </section>
                            </>
                        )}
                        {resend && (
                            <p className="text-sm text-content-muted" id="crm-finance-handoff-unanswered">
                                {t('crm.finance.handoff.unanswered')}
                            </p>
                        )}
                        {error && (
                            <p className="text-sm text-content-error" role="alert" id="crm-finance-handoff-error">
                                {error}
                            </p>
                        )}
                        <p className="text-xs text-content-muted">{t('crm.finance.invoiceNote')}</p>
                    </div>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    {!made && (
                        <Button variant="ghost" onClick={onClose} disabled={saving}>
                            {t('crm.common.cancel')}
                        </Button>
                    )}
                    <Button
                        variant="primary"
                        onClick={made ? onClose : () => void submit()}
                        disabled={saving || (!made && !resend && (!current || current.instructionCount === 0))}
                        loading={saving}
                        id="crm-finance-handoff-confirm"
                    >
                        {made ? t('crm.finance.handoff.done') : resend ? t('crm.finance.handoff.sendAgain') : t('crm.finance.handoff.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
