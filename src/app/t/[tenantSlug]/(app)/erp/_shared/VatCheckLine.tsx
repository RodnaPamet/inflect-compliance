'use client';

/**
 * What was known of the other side's VAT number: on a document at its own
 * moment and now, on a customer or supplier now. An answer is always shown
 * with its day, and a question without an answer never reads as "not valid".
 */
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { serviceCodeKey, VAT_STATE_VARIANT, type DocumentVatCheckWire, type VatStandingWire } from '@/lib/erp/checks/checks-ui';
import { useErpT } from './use-erp-ui';

export function VatStandingText({ standing }: { standing: VatStandingWire }) {
    const t = useErpT();
    const { answer, unanswered } = standing;
    return (
        <span className="flex flex-col gap-tight">
            <span className="flex flex-wrap items-center gap-tight">
                <StatusBadge variant={VAT_STATE_VARIANT[standing.state]} size="sm">
                    {t(`erp.checks.state.${standing.state}`)}
                </StatusBadge>
                {answer?.answeredOn && <span className="text-sm text-content-muted">{t('erp.checks.answeredOn', { day: formatDate(answer.answeredOn) })}</span>}
            </span>
            {answer && (
                <span className="break-all text-xs text-content-muted">
                    {answer.consultationNumber ? t('erp.checks.consultation', { number: answer.consultationNumber }) : t('erp.checks.withoutConsultation')}
                </span>
            )}
            {answer?.nameDiffers && <span className="text-xs text-content-warning">{t('erp.checks.nameDiffers')}</span>}
            {unanswered && (
                <span className="text-xs text-content-muted">
                    {t('erp.checks.unanswered', { at: formatDateTime(unanswered.requestedAt) })} {t(serviceCodeKey(unanswered.serviceCode))}
                </span>
            )}
        </span>
    );
}

/** The two lines a document's facts take: how the number stood then, and how it stands now when that is another answer. */
export function documentVatRows(t: ReturnType<typeof useErpT>, check: DocumentVatCheckWire | null, moment: 'issue' | 'approval'): Array<readonly [string, React.ReactNode]> {
    if (!check) return [];
    const then = check.then ?? null;
    const moved = !then || then.answer?.id !== check.now.answer?.id || then.unanswered?.id !== check.now.unanswered?.id;
    return [
        ...(then ? [[t(`erp.checks.at.${moment}`), <VatStandingText key="then" standing={then} />] as const] : []),
        ...(moved ? [[t('erp.checks.at.now'), <VatStandingText key="now" standing={check.now} />] as const] : []),
    ];
}
