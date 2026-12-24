'use client';

/**
 * Record what НАП answered (Inflect Business P19): that it received the file,
 * with the incoming number, or what it decided after processing it. The
 * decision needs its notice: a receipt alone never makes a filing accepted.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { filingAttemptPath, isSha256, rejectionCodesOf, sha256Of } from '@/lib/erp/filing/filing-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { TAX_ACQUISITIONS, taxInstant } from '@/lib/erp/tax-ui';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { ChoiceField, DayField, DayTimeField } from '../../../tax/fields';
import { HashField } from '../../HashField';
import { useFilingSend } from '../../use-filing-send';
import type { AttemptModalProps } from './AttemptStepModal';

const STALE = ['ERP_FILING_ATTEMPT_STATE'];
const MAX_CODES = 50;

export function AttemptAnswerModal({ detail, answer, onClose, onStale, onDone }: AttemptModalProps & { answer: 'receipt' | 'decision' }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useFilingSend(onStale, STALE);
    const [commandId] = useState(() => newErpCommandId('answer'));
    const [day, setDay] = useState('');
    const [time, setTime] = useState('');
    const [acquisition, setAcquisition] = useState<string>('PORTAL');
    const [notice, setNotice] = useState('');
    const [incomingNumber, setIncomingNumber] = useState(detail.attempt.incomingNumber ?? '');
    const [outcome, setOutcome] = useState('');
    const [codes, setCodes] = useState('');
    const [correctBy, setCorrectBy] = useState('');
    const receipt = answer === 'receipt';
    const rejected = outcome === 'REJECTED';
    const outcomes = [...(detail.can.recordAcceptance ? ['ACCEPTED' as const] : []), ...(detail.can.recordRejection ? ['REJECTED' as const] : [])];

    async function submit() {
        const at = taxInstant(day, time);
        if (receipt && !incomingNumber.trim()) return setError(t('erp.filings.need.incomingNumber'));
        if (!receipt && !outcome) return setError(t('erp.filings.need.outcome'));
        if (!at) return setError(t('erp.filings.need.moment'));
        if (!receipt && !notice.trim()) return setError(t('erp.filings.need.notice'));
        if (notice.trim() && !isSha256(notice)) return setError(t('erp.filings.hash.wrong'));
        const rejectionCodes = rejectionCodesOf(codes);
        if (rejectionCodes.length > MAX_CODES) return setError(t('erp.filings.need.fewerCodes', { max: MAX_CODES }));
        const shared = { expectedVersion: detail.attempt.version, commandId, acquisition, ...(notice.trim() ? { noticeSha256: sha256Of(notice) } : {}) };
        const body = receipt
            ? { ...shared, incomingNumber: incomingNumber.trim(), receivedAt: at }
            : { ...shared, outcome, decidedAt: at, ...(rejected && rejectionCodes.length > 0 ? { rejectionCodes } : {}), ...(rejected && correctBy ? { correctionDueDay: correctBy } : {}) };
        if (await send(`${filingAttemptPath(detail.attempt.id)}/${receipt ? 'receipt' : 'processing-decision'}`, body)) onDone();
    }

    return (
        <CloseFormModal
            id={`erp-attempt-${answer}-form`}
            title={t(`erp.filings.attempt.confirm.${answer}.title`)}
            description={t(`erp.filings.attempt.confirm.${answer}.description`)}
            confirmLabel={t(`erp.filings.attempt.confirm.${answer}.confirm`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {receipt ? (
                <FormField label={t('erp.filings.attempt.incomingNumber')} description={t('erp.filings.attempt.incomingNumberHint')} required>
                    <Input id="erp-attempt-incoming" value={incomingNumber} onChange={(e) => setIncomingNumber(e.target.value)} maxLength={64} autoComplete="off" />
                </FormField>
            ) : (
                <ChoiceField
                    id="erp-attempt-outcome"
                    label={t('erp.filings.attempt.outcome')}
                    options={outcomes.map((o) => ({ value: o, label: t(`erp.filings.attemptStatus.${o}`) }))}
                    value={outcome}
                    onChange={setOutcome}
                />
            )}
            <DayTimeField id="erp-attempt-at" dayLabel={t(receipt ? 'erp.filings.attempt.receivedAt' : 'erp.filings.attempt.decidedAt')} day={day} time={time} onDay={setDay} onTime={setTime} />
            <ChoiceField
                id="erp-attempt-acquisition"
                label={t('erp.taxPackage.answers.how')}
                options={TAX_ACQUISITIONS.map((a) => ({ value: a, label: t(`erp.taxPackage.acquisition.${a}`) }))}
                value={acquisition}
                onChange={setAcquisition}
            />
            <HashField id="erp-attempt-notice" label={t('erp.filings.attempt.hash.noticeSha256')} value={notice} onChange={setNotice} required={!receipt} />
            {rejected && (
                <>
                    <FormField label={t('erp.filings.attempt.codes')} description={t('erp.filings.attempt.codesHint')}>
                        <Textarea id="erp-attempt-codes" value={codes} onChange={(e) => setCodes(e.target.value)} rows={3} />
                    </FormField>
                    <DayField id="erp-attempt-correct-by" label={t('erp.filings.attempt.correctBy')} description={t('erp.filings.attempt.correctByHint')} value={correctBy} onChange={setCorrectBy} required={false} />
                </>
            )}
        </CloseFormModal>
    );
}
