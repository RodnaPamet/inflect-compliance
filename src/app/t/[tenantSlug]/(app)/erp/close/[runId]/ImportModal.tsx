'use client';

/**
 * State what an outside system holds on the last day of the month (Inflect
 * Business P18): one balance per account, and the corrections still on their
 * way. An account left blank is not stated; it is never read as zero.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ERP_CLOSE_PENDING_CODES } from '@/lib/erp/close/codes';
import type { ErpExternalCloseSourceCode } from '@/lib/erp/close/contract';
import { CLOSE_SOURCE_CONTROL, closeAmountInput, closeBase, isCloseBalance, isCloseRef, type ClosePeriod } from '@/lib/erp/close/close-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { CloseFormModal } from '../CloseFormModal';
import { ChoiceField, EvidenceField } from '../fields';
import { useCloseSend } from '../use-close-send';
import { useCloseAccounts } from './use-close-accounts';

interface Pending {
    key: number;
    pendingCode: string;
    reference: string;
}

export function ImportModal({
    bookId,
    period,
    source,
    leaveOut,
    onClose,
    onStale,
    onDone,
}: {
    bookId: string;
    period: ClosePeriod;
    source: ErpExternalCloseSourceCode;
    /** Accounts the close reads for itself: nobody states a balance for them. */
    leaveOut: readonly string[];
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const [commandId] = useState(() => newErpCommandId('close-import'));
    const { accounts: all, loading, failed, truncated } = useCloseAccounts(bookId, CLOSE_SOURCE_CONTROL[source]);
    const accounts = all.filter((a) => !leaveOut.includes(a.code));
    const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
    const [pending, setPending] = useState<Pending[]>([]);
    const [evidence, setEvidence] = useState('');
    const { saving, error, send } = useCloseSend(onStale);

    const stated = accounts.filter((a) => (typed[a.code] ?? '').trim() !== '');
    const wrong = (code: string) => (typed[code] ?? '').trim() !== '' && !isCloseBalance(typed[code]);
    const ready = stated.length > 0 && !stated.some((a) => wrong(a.code)) && pending.every((p) => p.pendingCode && isCloseRef(p.reference)) && isCloseRef(evidence);
    const change = (key: number, over: Partial<Pending>) => setPending((rows) => rows.map((r) => (r.key === key ? { ...r, ...over } : r)));

    async function submit() {
        const done = await send(`${closeBase(bookId)}/imports`, {
            periodCode: period.periodCode,
            sourceCode: source,
            asOfDay: period.endsOn,
            balances: stated.map((a) => ({ accountCode: a.code, balance: closeAmountInput(typed[a.code]) })),
            pending: pending.map((p) => ({ pendingCode: p.pendingCode, reference: p.reference.trim() })),
            evidenceReference: evidence.trim(),
            commandId,
        });
        if (done) onDone();
    }

    return (
        <CloseFormModal
            id="erp-close-import"
            title={t('erp.close.import.title', { source: t(`erp.close.item.${source}`) })}
            description={t('erp.close.import.description', { day: formatDate(period.endsOn) })}
            confirmLabel={t('erp.close.import.confirm')}
            disabled={!ready}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {(failed || truncated || (!loading && accounts.length === 0)) && (
                <InlineNotice variant={failed ? 'error' : 'warning'} id="erp-close-import-accounts">
                    {t(failed ? 'erp.close.accountsFailed' : truncated ? 'erp.close.accountsTruncated' : 'erp.close.import.noAccounts')}
                </InlineNotice>
            )}
            {accounts.map((a) => (
                <FormField key={a.code} label={`${a.code} · ${a.label}`} error={wrong(a.code) ? t('erp.close.amountHint') : undefined}>
                    <Input
                        id={`erp-close-import-balance-${a.code}`}
                        inputMode="decimal"
                        value={typed[a.code] ?? ''}
                        onChange={(e) => setTyped((values) => ({ ...values, [a.code]: e.target.value }))}
                        placeholder={t('erp.close.import.balancePlaceholder', { currency: period.currency })}
                    />
                </FormField>
            ))}
            {accounts.length > 0 && <p className="text-xs text-content-muted">{t('erp.close.import.signHint')}</p>}
            {pending.map((p) => (
                <div key={p.key} className="space-y-compact border-t border-border-subtle pt-default" data-testid="erp-close-import-pending">
                    <ChoiceField
                        id={`erp-close-import-pending-kind-${p.key}`}
                        label={t('erp.close.import.pendingKind')}
                        options={ERP_CLOSE_PENDING_CODES.map((code) => ({ value: code, label: t(`erp.close.pendingCode.${code}`) }))}
                        value={p.pendingCode}
                        onChange={(pendingCode) => change(p.key, { pendingCode })}
                    />
                    <FormField label={t('erp.close.import.pendingReference')} required>
                        <Input id={`erp-close-import-pending-ref-${p.key}`} value={p.reference} maxLength={120} onChange={(e) => change(p.key, { reference: e.target.value })} />
                    </FormField>
                    <Button variant="ghost" size="sm" onClick={() => setPending((rows) => rows.filter((r) => r.key !== p.key))}>
                        {t('erp.close.import.removePending')}
                    </Button>
                </div>
            ))}
            <Button
                variant="secondary"
                size="sm"
                id="erp-close-import-pending-add"
                onClick={() => setPending((rows) => [...rows, { key: (rows.at(-1)?.key ?? 0) + 1, pendingCode: '', reference: '' }])}
            >
                {t('erp.close.import.addPending')}
            </Button>
            {pending.length > 0 && <p className="text-xs text-content-muted">{t('erp.close.import.pendingHint')}</p>}
            <EvidenceField id="erp-close-import-evidence" value={evidence} onChange={setEvidence} />
        </CloseFormModal>
    );
}
