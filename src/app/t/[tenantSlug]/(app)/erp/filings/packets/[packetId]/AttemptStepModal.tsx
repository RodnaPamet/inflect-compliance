'use client';

/**
 * Say what happened to a submission before НАП answered (Inflect Business
 * P19): it was handed off, the signing was refused, nobody knows whether it
 * arrived, or it was never sent. Once the file may have left, saying that it
 * was not signed or not sent needs evidence, because it lets the same file be
 * handed off again. An incoming number recorded by mistake is taken back here
 * too, on evidence of the mistake; the history keeps it.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { filingAttemptPath, isSha256, sha256Of, type FilingAttemptDetailWire } from '@/lib/erp/filing/filing-ui';
import { attemptCodeKey } from '@/lib/erp/filing/packet-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { TAX_ACQUISITIONS } from '@/lib/erp/tax-ui';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { ChoiceField } from '../../../tax/fields';
import { HashField } from '../../HashField';
import { useFilingSend } from '../../use-filing-send';

const STALE = ['ERP_FILING_ATTEMPT_STATE'];
const PATH = { handOff: 'handoff', signingRefused: 'signing-refusal', uncertain: 'uncertain', notSent: 'not-sent', receiptWithdrawn: 'receipt-withdrawal' } as const;
export type AttemptPlainStep = keyof typeof PATH;

export interface AttemptModalProps {
    readonly detail: FilingAttemptDetailWire;
    readonly onClose: () => void;
    readonly onStale: () => void;
    readonly onDone: () => void;
}

export function AttemptStepModal({ detail, step, onClose, onStale, onDone }: AttemptModalProps & { step: AttemptPlainStep }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useFilingSend(onStale, STALE);
    const [commandId] = useState(() => newErpCommandId('step'));
    const codes: readonly string[] = step === 'handOff' ? [] : detail.codes[step];
    const [code, setCode] = useState(codes.length === 1 ? codes[0] : '');
    const [first, setFirst] = useState('');
    const [second, setSecond] = useState('');
    const [acquisition, setAcquisition] = useState<string>('PORTAL');
    const { attempt } = detail;
    const takesBack = step === 'receiptWithdrawn';
    const needsEvidence = takesBack || ((step === 'notSent' || step === 'signingRefused') && attempt.status !== 'READY');

    async function submit() {
        if (codes.length > 0 && !code) return setError(t('erp.filings.need.reason'));
        if ([first, second].some((h) => h.trim() !== '' && !isSha256(h))) return setError(t('erp.filings.hash.wrong'));
        if (needsEvidence && !first.trim()) return setError(t(takesBack ? 'erp.filings.need.mistake' : 'erp.filings.need.evidence'));
        const named = (key: string, hash: string) => (hash.trim() ? { [key]: sha256Of(hash) } : {});
        const more = step === 'handOff' ? { ...named('signedSha256', first), ...named('timestampSha256', second) } : { code, ...(needsEvidence ? named('evidenceSha256', first) : {}), ...(takesBack ? { acquisition } : {}) };
        if (await send(`${filingAttemptPath(attempt.id)}/${PATH[step]}`, { expectedVersion: attempt.version, commandId, ...more })) onDone();
    }

    return (
        <CloseFormModal
            id={`erp-attempt-${step}-form`}
            title={t(`erp.filings.attempt.confirm.${step}.title`)}
            description={t(`erp.filings.attempt.confirm.${step}.description`)}
            confirmLabel={t(`erp.filings.attempt.confirm.${step}.confirm`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {codes.length > 0 && (
                <ChoiceField
                    id="erp-attempt-code"
                    label={t('erp.filings.reason')}
                    options={codes.map((c) => {
                        const key = attemptCodeKey(c);
                        return { value: c, label: key ? t(`erp.filings.attemptCode.${key}`) : c };
                    })}
                    value={code}
                    onChange={setCode}
                />
            )}
            {step === 'handOff' && (
                <>
                    <HashField id="erp-attempt-signed" label={t('erp.filings.attempt.hash.signedSha256')} description={t('erp.filings.attempt.hash.signedHint')} value={first} onChange={setFirst} />
                    <HashField id="erp-attempt-timestamp" label={t('erp.filings.attempt.hash.timestampSha256')} value={second} onChange={setSecond} />
                </>
            )}
            {takesBack && (
                <ChoiceField
                    id="erp-attempt-acquisition"
                    label={t('erp.taxPackage.answers.how')}
                    options={TAX_ACQUISITIONS.map((a) => ({ value: a, label: t(`erp.taxPackage.acquisition.${a}`) }))}
                    value={acquisition}
                    onChange={setAcquisition}
                />
            )}
            {needsEvidence && (
                <HashField
                    id="erp-attempt-evidence"
                    label={t(takesBack ? 'erp.filings.attempt.mistake' : 'erp.filings.attempt.evidence')}
                    description={t(takesBack ? 'erp.filings.attempt.mistakeHint' : 'erp.filings.attempt.evidenceHint')}
                    value={first}
                    onChange={setFirst}
                    required
                />
            )}
        </CloseFormModal>
    );
}
