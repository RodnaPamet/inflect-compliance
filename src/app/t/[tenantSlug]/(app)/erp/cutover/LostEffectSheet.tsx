'use client';

/**
 * One thing the restore lost (Inflect Business P27): what is known of it, and
 * the ways a person closes it. A sales document is recorded again on its own
 * form, under the number and day it already had.
 */
import { useCallback, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-ui';
import {
    isCutoverRef, lostEffectPath, settlementsFor, settleNeedsEvidence, settleNeedsTarget, type LostDocumentWire, type LostEffectRow, type SettleChoicesWire,
} from '@/lib/erp/cutover/cutover-ui';
import type { ErpLostEffectSettlement } from '@/lib/erp/restore-hold';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../_shared/ActModal';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { ChoiceField } from '../close/fields';
import { RecordAgainModal } from './RecordAgainModal';
import { useCutoverSend } from './use-cutover-send';

function SettleModal({ effect, onClose, onStale, onRefused, onDone }: { effect: LostEffectRow; onClose: () => void; onStale: () => void; onRefused: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const act = useCutoverSend(onStale, onRefused);
    const [settlement, setSettlement] = useState<ErpLostEffectSettlement | ''>('');
    const locale = useLocale();
    const [target, setTarget] = useState('');
    const [evidence, setEvidence] = useState('');
    const needsTarget = settlement !== '' && settleNeedsTarget(settlement);
    const mayName = needsTarget || (settlement === 'SETTLED_OUTSIDE' && effect.kind === 'PAYMENT_BATCH');
    const needsEvidence = settlement !== '' && settleNeedsEvidence(settlement);
    const read = useTenantSWR<SettleChoicesWire>(mayName ? lostEffectPath(effect.id, 'settle') : null);
    const choices = (read.data?.items ?? []).map((c) => ({
        value: c.id, label: [c.label, c.party, c.amount && c.currency && bankAmountText(c.amount, c.currency, locale), formatDate(c.day)].filter(Boolean).join(' · '),
    }));
    const ready = settlement !== '' && (!needsTarget || target.trim() !== '') && (!needsEvidence || isCutoverRef(evidence));

    async function submit() {
        const done = await act.send(lostEffectPath(effect.id, 'settle'), {
            settlement,
            expectedVersion: effect.version,
            ...(mayName && target.trim() ? { targetId: target.trim() } : {}),
            ...(evidence.trim() ? { evidenceReference: evidence.trim() } : {}),
        });
        if (done) onDone();
    }

    return (
        <ActModal
            id="erp-restore-settle"
            title={t('erp.cutover.settle.title')}
            description={t('erp.cutover.settle.description')}
            confirm={t('erp.cutover.settle.confirm')}
            act={act}
            disabled={!ready}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            <ChoiceField
                id="erp-restore-settle-how"
                label={t('erp.cutover.settle.how')}
                options={settlementsFor(effect.kind).map((value) => ({ value, label: t(`erp.cutover.settlement.${value}`) }))}
                value={settlement}
                onChange={(value) => setSettlement(value as ErpLostEffectSettlement)}
            />
            {settlement !== '' && <InlineNotice variant="info" id="erp-restore-settle-rule">{t(`erp.cutover.settleRule.${settlement}`)}</InlineNotice>}
            {mayName && (
                <ChoiceField
                    id="erp-restore-settle-target"
                    label={t('erp.cutover.settle.target')}
                    description={t(needsTarget ? 'erp.cutover.settle.targetHint' : 'erp.cutover.settle.paidHint')}
                    options={choices}
                    value={target}
                    onChange={setTarget}
                    required={needsTarget}
                    search
                />
            )}
            {mayName && read.error && <InlineNotice variant="error" id="erp-restore-settle-failed">{t('erp.cutover.settle.choicesFailed')}</InlineNotice>}
            {mayName && read.data && (choices.length === 0 || read.data.truncated || read.data.withheld > 0) && (
                <InlineNotice variant="warning" id="erp-restore-settle-choices">
                    {t(`erp.cutover.settle.${read.data.withheld > 0 ? 'choicesWithheld' : choices.length === 0 ? 'choicesNone' : 'choicesCut'}`)}
                </InlineNotice>
            )}
            {settlement !== '' && (
                <FormField label={t('erp.close.evidence')} description={t('erp.close.evidenceHint')} required={needsEvidence}>
                    <Input id="erp-restore-settle-evidence" value={evidence} maxLength={120} onChange={(e) => setEvidence(e.target.value)} />
                </FormField>
            )}
        </ActModal>
    );
}

/**
 * Another document was given the number meanwhile. A number has one document in
 * a book, voided or not, so the lost one is then settled outside ERP.
 */
function TakenNumber({ effect, taken, mayAct, onStale, onRefused, onDone }: { effect: LostEffectRow; taken: NonNullable<LostDocumentWire['taken']>; mayAct: boolean; onStale: () => void; onRefused: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const act = useCutoverSend(onStale, onRefused);
    const [asking, setAsking] = useState(false);
    const voidable = taken.status === 'ISSUED' && !taken.posted;
    const said = taken.status === 'VOIDED' ? 'voided' : voidable ? 'voidable' : 'posted';
    return (
        <>
            <InlineNotice variant="warning" id="erp-restore-taken">
                {t(`erp.cutover.taken.${said}`, { number: taken.documentNumber ?? String(effect.documentNumber ?? '') })}
            </InlineNotice>
            {voidable && mayAct && (
                <Button variant="secondary" size="sm" onClick={() => setAsking(true)} id="erp-restore-void">
                    {t('erp.cutover.taken.act')}
                </Button>
            )}
            {asking && (
                <ActModal
                    id="erp-restore-void-dialog"
                    title={t('erp.cutover.taken.title')}
                    description={t('erp.cutover.taken.description')}
                    confirm={t('erp.cutover.taken.act')}
                    danger
                    act={act}
                    onConfirm={() => void act.send(lostEffectPath(effect.id, 'void-number'), { expectedVersion: taken.version }).then((done) => {
                        if (!done) return;
                        setAsking(false);
                        onDone();
                    })}
                    onClose={() => setAsking(false)}
                />
            )}
        </>
    );
}

export function LostEffectSheet({ effect, bookName, onClose, onStale, onDone, onRead }: { effect: LostEffectRow; bookName: string; onClose: () => void; onStale: () => void; onDone: (message: string) => void; onRead: () => void }) {
    const t = useTranslations('modules');
    const [step, setStep] = useState<'settle' | 'again' | null>(null);
    const isDocument = effect.kind === 'SALES_DOCUMENT';
    const read = useTenantSWR<LostDocumentWire>(isDocument ? lostEffectPath(effect.id, 'recover-document') : null);
    const doc = read.data;
    const { mutate } = read;
    const changed = useCallback(() => {
        setStep(null);
        void mutate();
        onStale();
    }, [mutate, onStale]);
    const finish = useCallback(
        (message: string) => {
            setStep(null);
            void mutate();
            onDone(message);
        },
        [mutate, onDone],
    );
    const readAgain = useCallback(() => {
        void mutate();
        onRead();
    }, [mutate, onRead]);
    const finishPosting = Boolean(doc?.awaitsPosting && doc.mayPost);

    return (
        <RecordSheet
            id="erp-restore-sheet"
            title={t(`erp.cutover.lostKind.${effect.kind}`)}
            description={t('erp.cutover.lost.sheetDescription')}
            failed={isDocument && Boolean(read.error)}
            ready={!isDocument || doc !== undefined}
            onClose={onClose}
        >
            <Facts
                id="erp-restore-facts"
                rows={[
                    [t('erp.cutover.lost.colState'), <StatusBadge key="s" variant={effect.state === 'OPEN' ? 'warning' : 'success'}>{effect.settlement ? t(`erp.cutover.settlement.${effect.settlement}`) : t('erp.cutover.lost.open')}</StatusBadge>],
                    ...(doc?.documentKind ? [[t('erp.cutover.lost.documentKind'), t(`erp.cutover.documentKind.${doc.documentKind}`)] as const] : []),
                    ...(isDocument ? [[t('erp.cutover.lost.documentNumber'), effect.documentNumber] as const] : []),
                    [t('erp.cutover.lost.colDay'), formatDate(effect.happenedOn)],
                    [t('erp.cutover.lost.colBook'), bookName],
                    [t('erp.cutover.lost.reference'), effect.reference],
                    [t('erp.cutover.lost.source'), effect.sourceReference],
                    ...(effect.settledAt ? [[t('erp.cutover.lost.settledAt'), formatDateTime(effect.settledAt)] as const] : []),
                    ...(effect.evidenceReference ? [[t('erp.close.evidence'), effect.evidenceReference] as const] : []),
                ]}
            />
            {effect.state === 'OPEN' && (
                <SheetSection id="erp-restore-next" title={t('erp.cutover.lost.next')} hint={t(`erp.cutover.lostNext.${effect.kind}`)}>
                    {doc?.taken && <TakenNumber effect={effect} taken={doc.taken} mayAct={effect.can.recover} onStale={changed} onRefused={readAgain} onDone={readAgain} />}
                    {doc?.onlyVoidLost && <InlineNotice variant="info" id="erp-restore-void-lost">{t('erp.cutover.lost.onlyVoidLost')}</InlineNotice>}
                    <div className="flex flex-wrap gap-compact">
                        {effect.can.recover && (
                            <Button variant="secondary" size="sm" onClick={() => setStep('again')} disabled={!doc || doc.taken !== null} id="erp-restore-again">
                                {t('erp.cutover.again.act')}
                            </Button>
                        )}
                        {effect.can.settle && (
                            <Button variant="secondary" size="sm" onClick={() => setStep('settle')} id="erp-restore-settle-open">
                                {t('erp.cutover.settle.act')}
                            </Button>
                        )}
                    </div>
                    {!effect.can.settle && <p className="text-sm text-content-muted">{t('erp.cutover.lost.approverSettles')}</p>}
                </SheetSection>
            )}
            {doc?.awaitsPosting && (
                <SheetSection id="erp-restore-posting" title={t('erp.cutover.again.unposted')} hint={t('erp.cutover.again.unpostedHint')}>
                    {finishPosting ? (
                        <Button variant="secondary" size="sm" onClick={() => setStep('again')} id="erp-restore-post">
                            {t('erp.cutover.again.postAct')}
                        </Button>
                    ) : (
                        <p className="text-sm text-content-muted">{t('erp.cutover.lost.approverSettles')}</p>
                    )}
                </SheetSection>
            )}
            {step === 'settle' && <SettleModal effect={effect} onClose={() => setStep(null)} onStale={changed} onRefused={readAgain} onDone={() => finish(t('erp.cutover.settle.done'))} />}
            {step === 'again' && doc && (
                <RecordAgainModal
                    doc={doc}
                    postingOnly={finishPosting}
                    onClose={() => setStep(null)}
                    onStale={changed}
                    onRefused={readAgain}
                    onDone={() => finish(t('erp.cutover.again.done'))}
                />
            )}
        </RecordSheet>
    );
}
