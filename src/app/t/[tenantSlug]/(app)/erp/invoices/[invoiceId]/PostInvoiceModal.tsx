'use client';

/**
 * Post an issued document to the ledger. The accounts are the ones the
 * Bulgarian chart uses for a sale, found in the book's own chart; a person
 * changes one only when their books differ.
 */
import { useCallback, useMemo, useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import {
    accountChoice, accrualCodes, INVOICES_PATH, invoiceRefusalKey, needsAccrual, needsVatAccount, OUTPUT_VAT_CODES, postBody, RECEIVABLE_CODES,
    REVENUE_CODES, type InvoiceDocument, type PostingAccount,
} from '@/lib/erp/invoices-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { ChoiceField, DayField } from '../../tax/fields';

const NO_REFUSALS: Readonly<Record<string, string>> = {};
const ID = 'erp-invoice-post';
type AccountField = 'receivableAccount' | 'revenueAccount' | 'vatAccount' | 'accrualAccount';
type ControlKind = 'RECEIVABLE' | 'VAT' | 'NONE';

export function PostInvoiceModal({ document, onClose, onDone, onStale }: {
    document: Pick<InvoiceDocument, 'id' | 'bookId' | 'version' | 'vatMinor' | 'advance' | 'taxPointDay' | 'documentNumber'>;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const chart = useTenantSWR<{ items: PostingAccount[] }>(`/erp/books/${document.bookId}/accounts?kind=POSTING`);
    const accounts = useMemo(() => chart.data?.items ?? [], [chart.data]);
    const [picked, setPicked] = useState<Partial<Record<AccountField, string>>>({});
    /** Null: the income belongs to the month of the tax point. */
    const [recognitionDay, setRecognitionDay] = useState<string | null>(null);
    const explain = useCallback(
        (refusal: DocRefusal) => {
            const key = invoiceRefusalKey(refusal.reason, refusal.details);
            return key ? t(key) : null;
        },
        [t],
    );
    const act = useDocAct('invoice-post', NO_REFUSALS, { explain, onStale });

    const optionsOf = (kind: ControlKind) => accounts.filter((a) => a.controlKind === kind).map((a) => ({ value: a.code, label: `${a.code} ${a.label}` }));
    const draft = {
        receivableAccount: picked.receivableAccount ?? accountChoice(accounts, 'RECEIVABLE', RECEIVABLE_CODES),
        revenueAccount: picked.revenueAccount ?? accountChoice(accounts, 'NONE', REVENUE_CODES),
        vatAccount: picked.vatAccount ?? accountChoice(accounts, 'VAT', OUTPUT_VAT_CODES),
        accrualAccount: picked.accrualAccount ?? accountChoice(accounts, 'NONE', accrualCodes(document.advance)),
        recognitionDay,
    };
    const accountField = (field: AccountField, kind: ControlKind) => (
        <ChoiceField
            id={`${ID}-${field}`}
            label={t(`erp.invoices.post.${field}`)}
            description={t(`erp.invoices.post.${field}Desc`)}
            options={optionsOf(kind)}
            value={draft[field] ?? ''}
            onChange={(code) => {
                act.setError(null);
                setPicked((now) => ({ ...now, [field]: code }));
            }}
            search
        />
    );
    const post = async () => {
        const built = postBody(draft, document);
        if (!built.ok) return act.setError(t(`erp.invoices.post.missing.${built.missing}`));
        if (await act.send(`${INVOICES_PATH}/${document.id}/post`, built.body)) onDone();
    };
    return (
        <ActModal
            id={ID}
            title={t('erp.invoices.post.title', { number: document.documentNumber ?? '' })}
            description={t('erp.invoices.post.desc')}
            confirm={t('erp.invoices.post.confirm')}
            size="lg"
            act={act}
            disabled={!chart.data}
            onConfirm={() => void post()}
            onClose={onClose}
        >
            {chart.error && !chart.data && <InlineNotice variant="error">{t('erp.invoices.loadFailed')}</InlineNotice>}
            {accountField('receivableAccount', 'RECEIVABLE')}
            {accountField('revenueAccount', 'NONE')}
            {needsVatAccount(document) && accountField('vatAccount', 'VAT')}
            {!document.advance && (
                <ChoiceField
                    id={`${ID}-when`}
                    label={t('erp.invoices.post.when')}
                    options={[
                        { value: 'SAME', label: t('erp.invoices.post.whenSame') },
                        { value: 'OTHER', label: t('erp.invoices.post.whenOther') },
                    ]}
                    value={recognitionDay === null ? 'SAME' : 'OTHER'}
                    onChange={(next) => setRecognitionDay(next === 'OTHER' ? '' : null)}
                />
            )}
            {recognitionDay !== null && (
                <DayField
                    id={`${ID}-recognitionDay`}
                    label={t('erp.invoices.post.recognitionDay')}
                    description={t('erp.invoices.post.recognitionDayDesc')}
                    value={recognitionDay}
                    onChange={setRecognitionDay}
                />
            )}
            {(needsAccrual(document, recognitionDay) || recognitionDay === '') && accountField('accrualAccount', 'NONE')}
        </ActModal>
    );
}
