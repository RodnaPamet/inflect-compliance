'use client';

/** Answer one line of the checklist (Inflect Business P27), with the document that proves it. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { UserCombobox } from '@/components/ui/user-combobox';
import { CUTOVER_ITEM_CODES, cutoverActPath, isCutoverRef, isLastNumberText, itemAnswersFor, knownOr, type CutoverItem, type CutoverWire, type ItemAnswer } from '@/lib/erp/cutover/cutover-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { ActModal } from '../../_shared/ActModal';
import { ChoiceField, DayField, EvidenceField } from '../../close/fields';
import { useCutoverSend, useLineName } from '../use-cutover-send';

export function AnswerModal({ cutover, item, onClose, onStale, onDone }: { cutover: CutoverWire; item: CutoverItem; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const lineName = useLineName();
    const act = useCutoverSend(onStale);
    const answers = itemAnswersFor(item);
    const [answer, setAnswer] = useState<ItemAnswer | ''>(answers.length === 1 ? answers[0] : '');
    const [evidence, setEvidence] = useState(item.evidenceReference ?? '');
    const [validUntil, setValidUntil] = useState(item.validUntil ?? '');
    const [owner, setOwner] = useState(item.ownerUserId);
    const [backup, setBackup] = useState(item.backupUserId);
    const [last, setLast] = useState(item.formerLastNumber === null ? '' : String(item.formerLastNumber));

    const proves = answer === 'DONE' || answer === 'NOT_NEEDED';
    const asksDay = answer === 'DONE' && item.itemCode === 'SERVICE_SIGN_OFF';
    const asksPeople = answer === 'DONE' && item.itemCode === 'DEADLINE_OWNER';
    const asksNumber = answer === 'DONE' && item.itemCode === 'NUMBERS_CONTINUE' && cutover.formerSystemLabel !== null;
    const samePerson = owner !== null && owner === backup;
    const ready =
        answer !== '' &&
        (!proves || isCutoverRef(evidence)) &&
        (!asksDay || validUntil !== '') &&
        (!asksPeople || (owner !== null && backup !== null && !samePerson)) &&
        (!asksNumber || isLastNumberText(last));

    async function submit() {
        const done = await act.send(cutoverActPath(cutover.id, `items/${encodeURIComponent(item.id)}/answer`), {
            answer,
            expectedVersion: item.version,
            ...(proves ? { evidenceReference: evidence.trim() } : {}),
            ...(asksDay ? { validUntil } : {}),
            ...(asksPeople ? { ownerUserId: owner, backupUserId: backup } : {}),
            ...(asksNumber ? { lastNumber: Number(last.trim()) } : {}),
        });
        if (done) onDone();
    }

    return (
        <ActModal
            id="erp-cutover-answer"
            title={lineName(item.itemCode, item.itemSubject)}
            description={t(`erp.cutover.itemHint.${knownOr(CUTOVER_ITEM_CODES, item.itemCode)}`)}
            confirm={t('erp.cutover.answer.confirm')}
            act={act}
            disabled={!ready}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            <ChoiceField
                id="erp-cutover-answer-value"
                label={t('erp.cutover.answer.label')}
                options={answers.map((value) => ({ value, label: t(`erp.cutover.answer.${value}`) }))}
                value={answer}
                onChange={(value) => setAnswer(value as ItemAnswer)}
            />
            {answer === 'OPEN' && <InlineNotice variant="info" id="erp-cutover-answer-open">{t('erp.cutover.answer.openAgain')}</InlineNotice>}
            {asksDay && <DayField id="erp-cutover-answer-until" label={t('erp.cutover.answer.validUntil')} description={t('erp.cutover.answer.validUntilHint')} value={validUntil} onChange={setValidUntil} before={cutover.cutoverDay} />}
            {asksPeople && (
                <>
                    <FormField label={t('erp.cutover.answer.owner')} required>
                        <UserCombobox tenantSlug={tenantSlug} seatsOf="ERP" id="erp-cutover-answer-owner" selectedId={owner} onChange={setOwner} forceDropdown matchTriggerWidth />
                    </FormField>
                    <FormField label={t('erp.cutover.answer.backup')} error={samePerson ? t('erp.cutover.refusal.ERP_CUTOVER_BACKUP_REQUIRED') : undefined} required>
                        <UserCombobox tenantSlug={tenantSlug} seatsOf="ERP" id="erp-cutover-answer-backup" selectedId={backup} onChange={setBackup} forceDropdown matchTriggerWidth />
                    </FormField>
                </>
            )}
            {asksNumber && (
                <FormField label={t('erp.cutover.answer.lastNumber')} description={t('erp.cutover.answer.lastNumberHint')} required>
                    <Input id="erp-cutover-answer-last" inputMode="numeric" value={last} maxLength={10} onChange={(e) => setLast(e.target.value)} />
                </FormField>
            )}
            {proves && <EvidenceField id="erp-cutover-answer-evidence" value={evidence} onChange={setEvidence} />}
        </ActModal>
    );
}
