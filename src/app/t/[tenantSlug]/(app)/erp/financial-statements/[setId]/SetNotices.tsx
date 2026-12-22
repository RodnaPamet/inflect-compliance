'use client';

/** Where the statements stand and what comes next (Inflect Business P18.3), above every tab. */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { STATEMENT_CLOSED_CODES, statementCodeKey, type StatementSetWire } from '@/lib/erp/statements/statements-ui';

export function SetNotices({ set, signed, packaged, onChecks }: { set: StatementSetWire; signed: boolean; packaged: boolean; /** Null on the checks tab, which lists them already. */ onChecks: (() => void) | null }) {
    const t = useTranslations('modules.erp.financialStatements');
    const { setStatus: status, blockerCount, can } = set;
    const next = () => {
        if (set.integrity !== 'VERIFIED') return null;
        if (status === 'DRAFT' && blockerCount > 0) {
            if (!onChecks) return null;
            return (
                <InlineNotice variant="warning" id="erp-statement-blocked">
                    <span className="flex flex-wrap items-center justify-between gap-compact">
                        <span className="min-w-0">{t('state.blocked', { count: blockerCount })}</span>
                        <Button variant="secondary" size="sm" id="erp-statement-see-checks" onClick={onChecks}>
                            {t('state.seeChecks')}
                        </Button>
                    </span>
                </InlineNotice>
            );
        }
        if (status === 'DRAFT') return <InlineNotice variant="info">{t(can.submit ? 'state.draft' : 'state.draftWaits')}</InlineNotice>;
        if (status === 'PENDING_APPROVAL') return <InlineNotice variant="info" id="erp-statement-pending">{t(can.approve ? 'state.toApprove' : set.onePersonAllowed ? 'state.waits' : 'state.needsAnother')}</InlineNotice>;
        if (status === 'APPROVED' && set.correctionRequiredAt) {
            return (
                <InlineNotice variant="warning" id="erp-statement-to-correct">
                    {t('state.toCorrect', { day: formatDate(set.correctionRequiredAt) })}
                </InlineNotice>
            );
        }
        if (status === 'APPROVED') {
            const after = set.statementBasis === 'PROVISIONAL' ? 'state.provisional' : packaged ? 'state.packaged' : signed ? 'state.toPublish' : 'state.toSign';
            return <InlineNotice variant="success">{t(after)}</InlineNotice>;
        }
        return (
            <InlineNotice variant="info" id="erp-statement-closed">
                {t(set.closedCode === 'REPLACED' || set.closedCode === 'CORRECTED' ? 'state.replaced' : 'state.closed', { reason: t(`closed.${statementCodeKey(STATEMENT_CLOSED_CODES, set.closedCode)}`) })}
            </InlineNotice>
        );
    };
    return (
        <div className="space-y-compact">
            {set.integrity !== 'VERIFIED' && (
                <InlineNotice variant="error" id="erp-statement-altered">
                    {t('state.altered')}
                </InlineNotice>
            )}
            {next()}
            {set.statements.catalogueStatus === 'NOT_REVIEWED' && <p className="text-sm text-content-muted">{t('state.layoutNotReviewed')}</p>}
        </div>
    );
}
