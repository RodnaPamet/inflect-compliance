'use client';

/**
 * Say what happened to a submission before НАП answered (Inflect Business
 * P19): it was handed off, the signing was refused, nobody knows whether it
 * arrived, or it was never sent. The last needs evidence once the file may
 * have left, because it lets the same file be handed off again.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { filingAttemptPath, isSha256, sha256Of, type FilingAttemptDetailWire } from '@/lib/erp/filing/filing-ui';
import { attemptCodeKey } from '@/lib/erp/filing/packet-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { ChoiceField } from '../../../tax/fields';
import { HashField } from '../../HashField';
import { useFilingSend } from '../../use-filing-send';

const STALE = ['ERP_FILING_ATTEMPT_STATE'];
const PATH = { handOff: 'handoff', signingRefused: 'signing-refusal', uncertain: 'uncertain', notSent: 'not-sent' } as const;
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
    const { attempt } = detail;
    const needsEvidence = step === 'notSent' && attempt.status !== 'READY';

    async function submit() {
        if (codes.length > 0 && !code) return setError(t('erp.filings.need.reason'));
        if ([first, second].some((h) => h.trim() !== '' && !isSha256(h))) return setError(t('erp.filings.hash.wrong'));
        if (needsEvidence && !first.trim()) return setError(t('erp.filings.need.evidence'));
        const named = (key: string, hash: string) => (hash.trim() ? { [key]: sha256Of(hash) } : {});
        const more = step === 'handOff' ? { ...named('signedSha256', first), ...named('timestampSha256', second) } : { code, ...(needsEvidence ? named('evidenceSha256', first) : {}) };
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
            {needsEvidence && (
                <HashField id="erp-attempt-evidence" label={t('erp.filings.attempt.evidence')} description={t('erp.filings.attempt.evidenceHint')} value={first} onChange={setFirst} required />
            )}
        </CloseFormModal>
    );
}
