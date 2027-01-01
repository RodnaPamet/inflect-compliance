'use client';

/**
 * One move to ERP (Inflect Business P27).
 *
 *   Checklist   what has to be true first, and who proved it
 *   Figures     what was frozen
 *   Signatures  who signs the frozen figures, and as what
 *   Areas       each area starts in ERP, or goes back, one at a time
 *
 * The header carries the one next act the server offers this person. Every
 * step names the version on screen; a move changed meanwhile is read again and
 * the person acts again.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { RefreshCw, Undo2, X } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import {
    CUTOVER_ENDED_CODES, CUTOVER_STATUSES, CUTOVER_VARIANT, cutoverActPath, cutoverNextStep, knownOr, variantIn, type CutoverItem, type CutoverTabKey, type CutoverWire,
} from '@/lib/erp/cutover/cutover-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useClosePeople } from '../../close/use-people';
import { useCutoverSend } from '../use-cutover-send';
import { AnswerModal } from './AnswerModal';
import { CutoverAreas } from './CutoverAreas';
import { CutoverChecklist } from './CutoverChecklist';
import { CutoverFigures } from './CutoverFigures';
import { CutoverSignatures } from './CutoverSignatures';
import { CutoverStepModal, type CutoverStep } from './CutoverStepModal';

export function CutoverDetailClient({ cutover, userId }: { cutover: CutoverWire; userId: string | null }) {
    const t = useTranslations('modules');
    const router = useRouter();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(userId);
    const [tab, setTab] = useState<CutoverTabKey>('checklist');
    const [step, setStep] = useState<CutoverStep | null>(null);
    const [answering, setAnswering] = useState<CutoverItem | null>(null);

    const { can } = cutover;
    const status = knownOr(CUTOVER_STATUSES, cutover.cutoverStatus);
    const next = cutoverNextStep(cutover);
    const title = t('erp.cutover.move.no', { no: cutover.cutoverNo });

    const stale = () => {
        setStep(null);
        setAnswering(null);
        toast.error(t('erp.cutover.refusal.ERP_STALE_VERSION'));
        router.refresh();
    };
    const done = (message: string) => {
        setStep(null);
        setAnswering(null);
        toast.success(message);
        router.refresh();
    };
    /** A dialog may close after a refusal that says the move changed, so what is behind it is read again. */
    const close = () => {
        setStep(null);
        setAnswering(null);
        router.refresh();
    };
    const refresh = useCutoverSend(stale, () => router.refresh());
    async function readAgain() {
        if (await refresh.send(cutoverActPath(cutover.id, 'refresh'), { expectedVersion: cutover.version })) done(t('erp.cutover.one.refreshed'));
    }

    function goNext() {
        if (next === 'freeze' || next === 'finishFreeze') setStep({ kind: 'freeze' });
        else if (next === 'sign') setTab('signatures');
        else if (next === 'start') setTab('areas');
        else if (next === 'close') setStep({ kind: 'close' });
    }

    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.cutover.move.colState'), value: t(`erp.cutover.status.${status}`), variant: variantIn(CUTOVER_VARIANT, cutover.cutoverStatus), id: 'erp-cutover-status' },
        { label: t('erp.cutover.move.colDay'), value: formatDate(cutover.cutoverDay) },
        { label: t('erp.cutover.lost.colBook'), value: cutover.bookCode },
        { label: t('erp.cutover.move.colFormer'), value: cutover.formerSystemLabel ?? t('erp.cutover.move.noFormer') },
        { label: t('erp.cutover.one.setup'), value: t(cutover.setupKind === 'BY_HAND' ? 'erp.cutover.one.setupByHand' : 'erp.cutover.one.setupFull') },
        { label: t('erp.cutover.one.crm'), value: t(cutover.withCrm ? 'erp.cutover.one.crmYes' : 'erp.cutover.one.crmNo') },
        { label: t('erp.cutover.move.colBy'), value: nameOf(cutover.createdByUserId) },
    ];
    const offersAct = (can.freeze && (next === 'freeze' || next === 'finishFreeze')) || next === 'close' || (next === 'sign' && tab !== 'signatures') || (next === 'start' && tab !== 'areas');

    return (
        <EntityDetailLayout<CutoverTabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.cutover.title'), href: `/t/${tenantSlug}/erp/cutover?book=${encodeURIComponent(cutover.bookId)}` }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                <>
                    {can.refresh && (
                        <OverflowAction label={t('erp.cutover.one.action.refresh')} onSelect={() => void readAgain()} icon={RefreshCw}>
                            <Button variant="secondary" icon={<RefreshCw />} onClick={() => void readAgain()} loading={refresh.saving} disabled={refresh.saving} id="erp-cutover-refresh">
                                {t('erp.cutover.one.action.refresh')}
                            </Button>
                        </OverflowAction>
                    )}
                    {can.unfreeze && (
                        <OverflowAction label={t('erp.cutover.one.action.unfreeze')} onSelect={() => setStep({ kind: 'unfreeze' })} icon={Undo2}>
                            <Button variant="secondary" icon={<Undo2 />} onClick={() => setStep({ kind: 'unfreeze' })} id="erp-cutover-unfreeze">
                                {t('erp.cutover.one.action.unfreeze')}
                            </Button>
                        </OverflowAction>
                    )}
                    {can.abandon && (
                        <OverflowAction label={t('erp.cutover.one.action.abandon')} onSelect={() => setStep({ kind: 'abandon' })} icon={X}>
                            <Button variant="secondary" icon={<X />} onClick={() => setStep({ kind: 'abandon' })} id="erp-cutover-abandon">
                                {t('erp.cutover.one.action.abandon')}
                            </Button>
                        </OverflowAction>
                    )}
                    {offersAct && (
                        <PrimaryAction>
                            <Button variant="primary" onClick={goNext} id="erp-cutover-next">
                                {t(`erp.cutover.one.next.${next}`)}
                            </Button>
                        </PrimaryAction>
                    )}
                </>
            }
            tabs={[
                { key: 'checklist', label: t('erp.cutover.one.tabChecklist'), count: cutover.open.length || undefined },
                { key: 'figures', label: t('erp.cutover.one.tabFigures') },
                { key: 'signatures', label: t('erp.cutover.one.tabSignatures'), count: cutover.cutoverStatus === 'FROZEN' ? cutover.missing.length || undefined : undefined },
                { key: 'areas', label: t('erp.cutover.one.tabAreas'), count: cutover.areas.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {refresh.error && <InlineNotice variant="error" id="erp-cutover-refresh-error">{refresh.error}</InlineNotice>}
                {next !== null && (
                    <InlineNotice variant={next === 'checklist' || next === 'finishFreeze' ? 'warning' : 'info'} id="erp-cutover-waits">
                        {t(`erp.cutover.one.wait.${next}`, { count: next === 'checklist' ? cutover.open.length : cutover.missing.length, day: formatDate(cutover.closableFrom) })}
                    </InlineNotice>
                )}
                {cutover.endedAt && (
                    <InlineNotice variant="info" id="erp-cutover-ended">
                        {t('erp.cutover.one.ended', { when: formatDateTime(cutover.endedAt), why: t(`erp.cutover.endedCode.${knownOr(CUTOVER_ENDED_CODES, cutover.endedCode)}`) })}
                    </InlineNotice>
                )}
                {tab === 'checklist' && <CutoverChecklist cutover={cutover} nameOf={nameOf} onAnswer={setAnswering} />}
                {tab === 'figures' && <CutoverFigures cutover={cutover} nameOf={nameOf} />}
                {tab === 'signatures' && <CutoverSignatures cutover={cutover} nameOf={nameOf} onSign={(capacity) => setStep({ kind: 'sign', capacity })} />}
                {tab === 'areas' && <CutoverAreas cutover={cutover} nameOf={nameOf} onStep={setStep} />}
            </div>

            {answering && <AnswerModal cutover={cutover} item={answering} onClose={close} onStale={stale} onDone={() => done(t('erp.cutover.answer.done'))} />}
            {step && <CutoverStepModal cutover={cutover} step={step} onClose={close} onStale={stale} onRefused={() => router.refresh()} onDone={done} />}
        </EntityDetailLayout>
    );
}
