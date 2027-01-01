'use client';

/**
 * Every step of a move that asks first (Inflect Business P27): freezing the
 * figures, taking the freeze back, signing, starting an area, giving it back,
 * leaving it out, giving the move up and closing it. The dialog says what will
 * happen before the person confirms.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { AREA_RETURN_CODES, CUTOVER_ABANDON_CODES, cutoverActPath, type CutoverWire } from '@/lib/erp/cutover/cutover-ui';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import type { ErpCutoverCapacity } from '@/lib/erp/cutover/plan';
import { ActModal } from '../../_shared/ActModal';
import { ChoiceField } from '../../close/fields';
import { useCutoverSend } from '../use-cutover-send';

export type CutoverStep =
    | { kind: 'freeze' | 'unfreeze' | 'abandon' | 'close' }
    | { kind: 'sign'; capacity: ErpCutoverCapacity }
    | { kind: 'activate' | 'return' | 'leave'; area: ErpArea };

const areaAct = { activate: 'activate', return: 'return', leave: 'abandon' } as const;

function pathOf(cutover: CutoverWire, step: CutoverStep): string {
    return 'area' in step ? cutoverActPath(cutover.id, `areas/${step.area}/${areaAct[step.kind]}`) : cutoverActPath(cutover.id, step.kind);
}

export function CutoverStepModal({
    cutover, step, onClose, onStale, onRefused, onDone,
}: {
    cutover: CutoverWire;
    step: CutoverStep;
    onClose: () => void;
    onStale: () => void;
    /** A freeze that found something open takes itself back, which is a new version. */
    onRefused: () => void;
    onDone: (message: string) => void;
}) {
    const t = useTranslations('modules');
    const act = useCutoverSend(onStale, step.kind === 'freeze' ? onRefused : undefined);
    const [why, setWhy] = useState('');
    const area = 'area' in step ? t(`erp.cutover.area.${step.area}`) : '';
    const capacity = step.kind === 'sign' ? t(`erp.cutover.capacity.${step.capacity}`) : '';
    const words = { area, capacity, day: formatDate(cutover.cutoverDay), former: cutover.formerSystemLabel ?? t('erp.cutover.one.formerFallback') };
    const asksWhy = step.kind === 'abandon' || step.kind === 'return';

    async function submit() {
        const body =
            step.kind === 'sign'
                ? { capacity: step.capacity, freezeHash: cutover.freezeHash }
                : { expectedVersion: cutover.version, ...(step.kind === 'abandon' ? { abandonCode: why } : {}), ...(step.kind === 'return' ? { returnedCode: why } : {}) };
        if (await act.send(pathOf(cutover, step), body)) onDone(t(`erp.cutover.step.${step.kind}.done`, words));
    }

    return (
        <ActModal
            id={`erp-cutover-${step.kind}-dialog`}
            title={t(`erp.cutover.step.${step.kind}.title`, words)}
            description={t(`erp.cutover.step.${step.kind}.description`, words)}
            confirm={t(`erp.cutover.step.${step.kind}.confirm`, words)}
            dismiss={t('erp.cutover.step.dismiss')}
            act={act}
            disabled={(asksWhy && why === '') || (step.kind === 'sign' && cutover.freezeHash === null)}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            <InlineNotice variant={step.kind === 'activate' || step.kind === 'freeze' ? 'warning' : 'info'} id="erp-cutover-step-after">
                {t(`erp.cutover.step.${step.kind}.after`, words)}
            </InlineNotice>
            {step.kind === 'abandon' && (
                <ChoiceField
                    id="erp-cutover-step-why"
                    label={t('erp.cutover.step.why')}
                    options={CUTOVER_ABANDON_CODES.map((value) => ({ value, label: t(`erp.cutover.endedCode.${value}`) }))}
                    value={why}
                    onChange={setWhy}
                />
            )}
            {step.kind === 'return' && (
                <ChoiceField
                    id="erp-cutover-step-why"
                    label={t('erp.cutover.step.why')}
                    options={AREA_RETURN_CODES.map((value) => ({ value, label: t(`erp.cutover.returnCode.${value}`) }))}
                    value={why}
                    onChange={setWhy}
                />
            )}
        </ActModal>
    );
}
