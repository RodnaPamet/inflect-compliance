'use client';

/**
 * What a person reports about a filing short of an answer (Inflect Business
 * P24): it may or may not have gone, signing failed, nothing was sent, or the
 * number was the wrong one. Each names a reason from a closed list, and what
 * shows it wherever the filing had already left our hands.
 */
import { useState } from 'react';
import { RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES } from '@/lib/erp/declarations/adapters';
import { attemptStepsPath, DECLARATION_ANSWER_SOURCES } from '@/lib/erp/declarations/declarations-ui';
import { isSha256 } from '@/lib/erp/filing/filing-ui';
import { HashField } from '../../../filings/HashField';
import { ChoiceField } from '../../../tax/fields';
import { HrDialog } from '../../HrDialog';
import { useCommandId } from '../../use-hr-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';
import type { AttemptDialogProps } from './AttemptCard';

type Step = 'uncertain' | 'signingRefused' | 'notSent' | 'receiptWithdrawn';
const WIRE: Readonly<Record<Step, string>> = { uncertain: 'UNCERTAIN', signingRefused: 'SIGNING_REFUSED', notSent: 'NOT_SENT', receiptWithdrawn: 'RECEIPT_WITHDRAWN' };

export function AttemptStepModal({ attempt, step, ...dialog }: AttemptDialogProps & { step: Step }) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const [code, setCode] = useState('');
    const [source, setSource] = useState('');
    const [evidence, setEvidence] = useState('');
    const codes: readonly string[] = { uncertain: UNCERTAIN_CODES, signingRefused: SIGNING_REFUSED_CODES, notSent: attempt.notSentCodes, receiptWithdrawn: RECEIPT_WITHDRAWN_CODES }[step];
    const mistake = step === 'receiptWithdrawn';
    // Before it was handed off nothing can have been sent, so there is nothing to show.
    const needsEvidence = mistake || (step !== 'uncertain' && attempt.status !== 'READY');
    return (
        <HrDialog
            {...dialog}
            id={`erp-filing-${step}`}
            title={t(`erp.filings.attempt.confirm.${step}.title`)}
            description={t(step === 'uncertain' || step === 'signingRefused' ? `erp.declarations.filing.confirm.${step}` : `erp.filings.attempt.confirm.${step}.description`)}
            submitLabel={t(`erp.filings.attempt.confirm.${step}.confirm`)}
            version={attempt.version}
            send={(expectedVersion) => {
                if (!code) return t('erp.filings.need.reason');
                if (mistake && !source) return t('erp.declarations.filing.sourceMissing');
                if (needsEvidence && !isSha256(evidence)) return t(mistake ? 'erp.filings.need.mistake' : 'erp.filings.need.evidence');
                const draft = {
                    step: WIRE[step], expectedVersion, code, ...(mistake ? { acquisition: source } : {}), ...(needsEvidence ? { evidenceSha256: evidence.trim().toLowerCase() } : {}),
                };
                return send(attemptStepsPath(attempt.id), { ...draft, commandId: commandIdFor(draft) });
            }}
        >
            <ChoiceField id="erp-filing-step-code" label={t('erp.payroll.discard.codeLabel')} options={codes.map((c) => ({ value: c, label: t(`erp.filings.attemptCode.${c}`) }))} value={code} onChange={setCode} />
            {mistake && (
                <ChoiceField
                    id="erp-filing-step-source"
                    label={t('erp.taxPackage.answers.how')}
                    options={DECLARATION_ANSWER_SOURCES.map((s) => ({ value: s, label: t(`erp.taxPackage.acquisition.${s}`) }))}
                    value={source}
                    onChange={setSource}
                />
            )}
            {needsEvidence && (
                <HashField
                    id="erp-filing-step-evidence"
                    label={t(mistake ? 'erp.filings.attempt.mistake' : 'erp.filings.attempt.evidence')}
                    description={t(mistake ? 'erp.filings.attempt.mistakeHint' : 'erp.filings.attempt.evidenceHint')}
                    value={evidence}
                    onChange={setEvidence}
                    required
                />
            )}
        </HrDialog>
    );
}
