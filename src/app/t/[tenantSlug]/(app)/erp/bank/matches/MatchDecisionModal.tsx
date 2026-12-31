'use client';

/**
 * One step on a bank match (Inflect Business P20.3): approve or reject it,
 * take back one's own proposal (the server's rejection, made by its proposer),
 * ask for it to be undone, or decide that request. Each step names the version
 * on screen. A match changed or decided meanwhile is read again and the person
 * acts again; any other refusal, a self-approval included, is shown in the
 * server's words.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { BANK_REJECTION_CODES, BANK_UNMATCH_CODES } from '@/lib/erp/bank-match-codes';
import type { BankMatchAnswer } from '@/lib/erp/bank-match-ui';
import { erpSend } from '@/lib/erp/send-ui';

export type MatchStep = 'approve' | 'reject' | 'withdraw' | 'unmatch' | 'approveUnmatch' | 'declineUnmatch';

const ROUTE: Record<MatchStep, string> = {
    approve: 'approve',
    reject: 'reject',
    withdraw: 'reject',
    unmatch: 'unmatch',
    approveUnmatch: 'unmatch-decision',
    declineUnmatch: 'unmatch-decision',
};
/** Refusals that mean the match on screen is out of date. */
const RELOAD_REASONS: ReadonlySet<string | null> = new Set(['ERP_STALE_VERSION', 'ERP_BANK_MATCH_DECIDED']);

export function MatchDecisionModal({
    step,
    match,
    onClose,
    onDone,
    onStale,
}: {
    step: MatchStep;
    match: { id: string; version: number; entryDay: string };
    onClose: () => void;
    onDone: (answer: BankMatchAnswer) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState('');
    const [day, setDay] = useState(match.entryDay);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const rejects = step === 'reject' || step === 'withdraw';
    const codes =
        rejects
            ? BANK_REJECTION_CODES.map((c) => ({ value: c as string, label: t(`erp.bankWork.matches.rejection.${c}`) }))
            : step === 'unmatch'
              ? BANK_UNMATCH_CODES.map((c) => ({ value: c as string, label: t(`erp.bankWork.matches.unmatchReason.${c}`) }))
              : null;

    async function submit() {
        if (codes && !code) {
            setError(t('erp.bankWork.matches.needReason'));
            return;
        }
        if (step === 'unmatch' && !day) {
            setError(t('erp.bankWork.matches.needDay'));
            return;
        }
        const extra =
            rejects
                ? { rejectionCode: code }
                : step === 'unmatch'
                  ? { unmatchCode: code, unmatchDay: day }
                  : step === 'approveUnmatch'
                    ? { decision: 'APPROVE' }
                    : step === 'declineUnmatch'
                      ? { decision: 'DECLINE' }
                      : {};
        setSaving(true);
        setError(null);
        const result = await erpSend<BankMatchAnswer>(
            apiUrl(`/erp/bank-matches/${match.id}/${ROUTE[step]}`),
            { expectedVersion: match.version, ...extra },
            t('erp.bankWork.matches.stepFailed'),
        );
        setSaving(false);
        if (!result.ok) {
            if (RELOAD_REASONS.has(result.reason)) onStale();
            else setError(result.message);
            return;
        }
        onDone(result.body);
    }

    const title = t(`erp.bankWork.matches.step.${step}`);
    const description = t(`erp.bankWork.matches.stepDesc.${step}`);
    const earliest = parseYMD(match.entryDay);
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    {codes && (
                        <FormField label={t('erp.bankWork.matches.reason')} required>
                            <Combobox
                                hideSearch
                                id="erp-bank-match-code"
                                options={codes}
                                selected={codes.find((o) => o.value === code) ?? null}
                                setSelected={(o) => {
                                    setCode(o?.value ?? '');
                                    setError(null);
                                }}
                                placeholder={t('erp.bankWork.matches.reasonPlaceholder')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    {step === 'unmatch' && (
                        <FormField label={t('erp.bankWork.matches.unmatchDay')} description={t('erp.bankWork.matches.unmatchDayDesc')} required>
                            <DatePicker
                                id="erp-bank-match-unmatch-day"
                                className="w-full"
                                align="start"
                                value={parseYMD(day)}
                                onChange={(next) => {
                                    setDay(toYMD(next) ?? '');
                                    setError(null);
                                }}
                                disabledDays={earliest ? { before: earliest } : undefined}
                            />
                        </FormField>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-bank-match-step-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.bankWork.matches.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-bank-match-confirm">
                        {title}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
