'use client';

/**
 * The timer cannot be saved because its day is full (Islestone module A20e). It
 * is still on, and this asks what to do with it: record fewer minutes, at most
 * what the day still holds (Islestone's decision 263, which its server takes and
 * its browser never offered), or discard it, behind the undo toast as every
 * deletion of time. A day that holds nothing more leaves only the second.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { useDurationText } from '@/components/pm/work-items/fields/EstimateInput';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { parseDuration } from '@/lib/pm/work-items/estimate';

import { timeRefusal, useTimeWrites } from './use-time';

/** What the refused stop said: the sentence, and the minutes the day still holds. */
export interface FullDay {
    entryId: string;
    sentence: string;
    remaining: number;
}

export function StopTimerDialog({ full, onClose }: { full: FullDay; onClose: () => void }) {
    const t = useTranslations('modules.pm.time');
    const duration = useDurationText();
    const writes = useTimeWrites();
    const [spent, setSpent] = useState(full.remaining > 0 ? duration(full.remaining) : '');
    const discard = () => writes.remove({ id: full.entryId });
    const record = async (): Promise<string | null> => {
        const minutes = parseDuration(spent);
        if (minutes === null || minutes < 1 || minutes > full.remaining) return t('stopFull.invalid', { most: duration(full.remaining) });
        try {
            await writes.stopTimer(minutes);
            return null;
        } catch (err) {
            return timeRefusal(err, t('failed'));
        }
    };
    const holdsMore = full.remaining > 0;
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('stopFull.title')}
            description={full.sentence}
            submitLabel={holdsMore ? t('stopFull.record') : t('stopFull.discard')}
            onSubmit={async () => {
                if (holdsMore) return record();
                discard();
                return null;
            }}
        >
            {holdsMore ? (
                <>
                    <FormField label={t('dialog.spent')} description={t('dialog.spentHint')} required>
                        <Input id="pm-timer-fewer" value={spent} onChange={(e) => setSpent(e.target.value)} autoComplete="off" />
                    </FormField>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        text={t('stopFull.discard')}
                        onClick={() => {
                            discard();
                            onClose();
                        }}
                    />
                </>
            ) : (
                <p className="text-sm text-content-default">{t('stopFull.nothingLeft')}</p>
            )}
        </SettingsFormModal>
    );
}
