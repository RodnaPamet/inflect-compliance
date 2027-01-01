'use client';

/** Plan a move to ERP (Inflect Business P27): the day, the areas and where they are kept until then. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cutoversPath, needsMonthStart, type CutoverRow } from '@/lib/erp/cutover/cutover-ui';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import { ERP_BY_HAND_AREAS, ERP_CUTOVER_SETUP_KINDS, type ErpCutoverSetupKind } from '@/lib/erp/cutover/setup-kinds';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { ActModal } from '../_shared/ActModal';
import { DayField } from '../close/fields';
import { useCutoverSend } from './use-cutover-send';

/** One choice that is on or off, named beside its box. */
export function CheckField({ id, label, hint, checked, onChange }: { id: string; label: string; hint?: string; checked: boolean; onChange: (next: boolean) => void }) {
    return (
        <label className="flex items-start gap-compact text-sm">
            <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
            <span className="min-w-0">
                <span className="block text-content-default">{label}</span>
                {hint && <span className="block text-xs text-content-muted">{hint}</span>}
            </span>
        </label>
    );
}

const SETUP_WORDS = { FULL: 'setupFull', BY_HAND: 'setupByHand' } as const satisfies Record<ErpCutoverSetupKind, string>;

export function PlanModal({ bookId, freeAreas, onClose, onRefused, onDone }: { bookId: string; freeAreas: readonly ErpArea[]; onClose: () => void; onRefused: () => void; onDone: (cutoverId: string) => void }) {
    const t = useTranslations('modules');
    const act = useCutoverSend(onClose, onRefused);
    const [day, setDay] = useState('');
    const [setupKind, setSetupKind] = useState<ErpCutoverSetupKind>('FULL');
    const [areas, setAreas] = useState<ErpArea[]>([]);
    const [former, setFormer] = useState('');
    const [withCrm, setWithCrm] = useState(false);
    const [command, setCommand] = useState(() => ({ id: newErpCommandId('cutover-plan'), of: '' }));

    const byHand = setupKind === 'BY_HAND';
    const byHandAreas = freeAreas.filter((a) => (ERP_BY_HAND_AREAS as readonly ErpArea[]).includes(a));
    const offered = byHand ? byHandAreas : freeAreas;
    const chosen = offered.filter((a) => areas.includes(a));
    const monthStart = needsMonthStart(day, chosen);

    async function submit() {
        const input = { cutoverDay: day, areas: chosen, formerSystemLabel: byHand ? null : former.trim() || null, withCrm: !byHand && withCrm, setupKind };
        // The same input sent again is the same command; changed input is a new one.
        const of = JSON.stringify(input);
        const commandId = command.of === '' || command.of === of ? command.id : newErpCommandId('cutover-plan');
        setCommand({ id: commandId, of });
        const made = await act.send<{ cutover: CutoverRow }>(cutoversPath(bookId), { ...input, commandId });
        if (made) onDone(made.cutover.id);
    }

    return (
        <ActModal
            id="erp-cutover-plan"
            title={t('erp.cutover.plan.title')}
            description={t('erp.cutover.plan.description')}
            confirm={t('erp.cutover.plan.confirm')}
            act={act}
            disabled={day === '' || chosen.length === 0 || monthStart}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            {byHandAreas.length > 0 && (
                <div className="space-y-compact">
                    <p id="erp-cutover-plan-setup" className="text-sm font-medium text-content-emphasis">{t('erp.cutover.plan.setup')}</p>
                    <RadioGroup className="grid gap-compact" aria-labelledby="erp-cutover-plan-setup" value={setupKind} onValueChange={(v) => setSetupKind(v as ErpCutoverSetupKind)}>
                        {ERP_CUTOVER_SETUP_KINDS.map((kind) => (
                            <label key={kind} className="flex cursor-pointer items-start gap-compact text-sm">
                                <RadioGroupItem value={kind} id={`erp-cutover-plan-${kind}`} />
                                <span className="min-w-0">
                                    <span className="block text-content-default">{t(`erp.cutover.plan.${SETUP_WORDS[kind]}`)}</span>
                                    <span className="block text-xs text-content-muted">{t(`erp.cutover.plan.${SETUP_WORDS[kind]}Hint`)}</span>
                                </span>
                            </label>
                        ))}
                    </RadioGroup>
                </div>
            )}
            <DayField id="erp-cutover-plan-day" label={t('erp.cutover.plan.day')} description={t('erp.cutover.plan.dayHint')} value={day} onChange={setDay} />
            <div role="group" aria-labelledby="erp-cutover-plan-areas" className="space-y-compact">
                <p id="erp-cutover-plan-areas" className="text-sm font-medium text-content-emphasis">{t('erp.cutover.plan.areas')}</p>
                {offered.map((area) => (
                    <CheckField
                        key={area}
                        id={`erp-cutover-plan-${area}`}
                        label={t(`erp.cutover.area.${area}`)}
                        hint={t(`erp.cutover.areaHint.${area}`)}
                        checked={areas.includes(area)}
                        onChange={(on) => setAreas((now) => (on ? [...now, area] : now.filter((a) => a !== area)))}
                    />
                ))}
            </div>
            {monthStart && <InlineNotice variant="warning" id="erp-cutover-plan-month">{t('erp.cutover.refusal.ERP_CUTOVER_MONTH_START')}</InlineNotice>}
            {!byHand && (
                <>
                    <FormField label={t('erp.cutover.plan.former')} description={t('erp.cutover.plan.formerHint')}>
                        <Input id="erp-cutover-plan-former" value={former} maxLength={80} onChange={(e) => setFormer(e.target.value)} />
                    </FormField>
                    <CheckField id="erp-cutover-plan-crm" label={t('erp.cutover.plan.withCrm')} hint={t('erp.cutover.plan.withCrmHint')} checked={withCrm} onChange={setWithCrm} />
                </>
            )}
        </ActModal>
    );
}
