'use client';

/**
 * Add or change one time entry (Islestone module A19d; Islestone's
 * `components/time/TimeEntryDialog.tsx`, sub-phase 3.4b, same licensor; its
 * owner decisions 260, 264 and 267): the date, the time spent (typed as
 * "1h 30m", "1.5h", "90m" or "1 ч 30 мин" through the estimate's one parser,
 * never rounded), billable and a description. On My time the item is picked
 * too; on an item's Time panel it is the item. The server's refusal (a full
 * day, an archived project) is shown in the dialog. Billable starts as the
 * item's project has it (decision 271, A20c); for an item picked here it is left
 * out until the person says, and the server applies the project's.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { WorkItemPicker } from '@/components/pm/work-items/WorkItemPicker';
import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { TIME_LIMITS, type TimeEntryData } from '@/lib/pm/time/entries';
import { parseDuration } from '@/lib/pm/work-items/estimate';

import { timeRefusal, useTimeWrites } from './use-time';

export type TimeEntryTarget =
    /** `item` null: the person picks one. */
    | { mode: 'add'; item: { id: string; key: string; billableByDefault: boolean } | null; date: string }
    | { mode: 'edit'; entry: TimeEntryData; itemLabel: string };

/** Mounted only while it is open: its fields start from `target`. */
export function TimeEntryDialog({ target, onClose }: { target: TimeEntryTarget; onClose: () => void }) {
    const t = useTranslations('modules.pm.time');
    const duration = useDurationText();
    const writes = useTimeWrites();
    const entry = target.mode === 'edit' ? target.entry : null;
    const [picked, setPicked] = useState<{ id: string; label: string } | null>(null);
    const [date, setDate] = useState<string | null>(target.mode === 'edit' ? target.entry.workDate : target.date);
    const [spent, setSpent] = useState(entry?.minutes ? duration(entry.minutes) : '');
    // Null: not said, so the project's default applies.
    const [billable, setBillable] = useState<boolean | null>(target.mode === 'edit' ? target.entry.billable : (target.item?.billableByDefault ?? null));
    const [description, setDescription] = useState(entry?.description ?? '');

    const picks = target.mode === 'add' && target.item === null;
    const title = target.mode === 'edit' ? t('dialog.editOn', { item: target.itemLabel }) : target.item ? t('dialog.addOn', { item: target.item.key }) : t('add');

    const submit = async (): Promise<string | null> => {
        const itemId = target.mode === 'add' ? (target.item?.id ?? picked?.id) : target.entry.workItemId;
        if (picks && !itemId) return t('dialog.pickItem');
        if (!date) return t('dialog.pickDate');
        const minutes = parseDuration(spent);
        if (minutes === null || minutes < 1 || minutes > TIME_LIMITS.minutesMax) return t('dialog.invalidDuration');
        const body = { workDate: date, minutes, ...(billable === null ? {} : { billable }), description: description.trim() || null };
        try {
            if (entry) await writes.change(entry, body);
            else await writes.add(itemId!, body);
            return null;
        } catch (err) {
            return timeRefusal(err, t('failed'));
        }
    };

    return (
        <SettingsFormModal open onOpenChange={(open) => !open && onClose()} title={title} description={t('dialog.description')} submitLabel={t('dialog.save')} onSubmit={submit}>
            {picks && (
                <FormField label={t('dialog.item')} required>
                    <WorkItemPicker id="pm-time-item" value={picked} onChange={setPicked} label={t('dialog.item')} />
                </FormField>
            )}
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <FormField label={t('dialog.date')} required>
                    <DatePicker id="pm-time-date" value={parseYMD(date)} onChange={(d) => setDate(toYMD(d))} />
                </FormField>
                <FormField label={t('dialog.spent')} description={t('dialog.spentHint')} required>
                    <Input id="pm-time-spent" value={spent} onChange={(e) => setSpent(e.target.value)} autoComplete="off" />
                </FormField>
            </div>
            <div>
                <label className="flex items-center gap-tight text-sm" htmlFor="pm-time-billable">
                    <Checkbox
                        id="pm-time-billable"
                        checked={billable === true}
                        onCheckedChange={(c) => setBillable(c === true)}
                        aria-describedby={billable === null ? 'pm-time-billable-default' : undefined}
                    />
                    {t('billable')}
                </label>
                {billable === null && (
                    <p id="pm-time-billable-default" className="mt-tight text-xs text-content-muted">
                        {t('dialog.billableDefault')}
                    </p>
                )}
            </div>
            <FormField label={t('dialog.descriptionLabel')}>
                <Textarea id="pm-time-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={TIME_LIMITS.descriptionMax} />
            </FormField>
            {entry && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    text={t('dialog.delete')}
                    onClick={() => {
                        writes.remove(entry);
                        onClose();
                    }}
                />
            )}
        </SettingsFormModal>
    );
}
