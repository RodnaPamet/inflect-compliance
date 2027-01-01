'use client';

/**
 * VAT and numbering on the set-up page (Inflect Business): what is in force,
 * what waits for a second person and who that is, and why the last version was
 * sent back.
 */
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { policyStanding, type SetupBook, type SetupCan } from '@/lib/erp/setup-ui';
import { Facts } from '../_shared/RecordSheet';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';
import { policyFacts } from './policy-facts';
import { StepSection, type StepAct } from './StepSection';
import type { StepProps } from './SetupSteps';

export function PolicyStep({ step, book, can, onEdit, onDecide }: {
    step: StepProps;
    book: SetupBook;
    can: SetupCan;
    onEdit: () => void;
    onDecide: (decision: 'APPROVE' | 'REJECT') => void;
}) {
    const t = useErpT();
    const nameOf = useMemberName(t('erp.setup.formerMember'));
    const { approved, draft, rejected } = policyStanding(book.policies);
    const decides = Boolean(draft?.canDecide) && can.approve;
    const edit: StepAct = { label: t(`erp.setup.policy.${draft ? 'again' : approved ? 'change' : 'start'}`), onClick: onEdit };
    const act: StepAct | undefined = decides ? { label: t('erp.setup.policy.approve'), onClick: () => onDecide('APPROVE') } : can.manage ? edit : undefined;
    // Whose turn it is, in words: the person who prepared it is never the one who approves it.
    const waiting = !draft
        ? null
        : !draft.canDecide
          ? t('erp.setup.policy.waitsYours')
          : t(can.approve ? 'erp.setup.policy.waitsYou' : 'erp.setup.policy.waitsApprover', { name: nameOf(draft.draftedByUserId) ?? '—' });

    return (
        <StepSection
            {...step}
            act={act}
            more={
                decides ? (
                    <Button variant="secondary" onClick={() => onDecide('REJECT')} id="erp-setup-policy-reject">
                        {t('erp.setup.policy.reject')}
                    </Button>
                ) : undefined
            }
            blocked={t('erp.setup.blocked.manage')}
        >
            {approved && <Facts id="erp-setup-policy-facts" rows={policyFacts(t, approved, formatDate)} />}
            {draft && (
                <InlineNotice variant="warning" title={t('erp.setup.policy.waitsTitle')} id="erp-setup-policy-waiting">
                    <div className="space-y-compact">
                        <p>{waiting}</p>
                        <Facts rows={policyFacts(t, draft, formatDate)} />
                    </div>
                </InlineNotice>
            )}
            {rejected && (
                <InlineNotice variant="warning" title={t('erp.setup.policy.sentBackTitle')} id="erp-setup-policy-rejected">
                    {t('erp.setup.policy.sentBack', { reason: t(`erp.setup.rejection.${rejected.rejectionCode ?? 'OTHER'}`) })}
                </InlineNotice>
            )}
        </StepSection>
    );
}
