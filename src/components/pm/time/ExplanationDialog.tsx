'use client';

/**
 * Why a week is returned or reopened (Islestone module A20c; Islestone's
 * `components/time/ExplanationDialog.tsx`, sub-phase 3.4c, same licensor; its
 * owner decision 270): the approver's words, 1 to 2,000 characters, shown to
 * the person only. Mounted while it is open.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { TIMESHEET_LIMITS } from '@/lib/pm/time/timesheets';

export function ExplanationDialog({ act, onClose, onConfirm }: { act: 'return' | 'reopen'; onClose: () => void; onConfirm: (explanation: string) => Promise<string | null> }) {
    const t = useTranslations('modules.pm.time.timesheets');
    const [text, setText] = useState('');
    const submit = async (): Promise<string | null> => (text.trim() ? onConfirm(text.trim()) : t('explanationRequired'));
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={act === 'reopen' ? t('reopenTitle') : t('returnTitle')}
            description={act === 'reopen' ? t('reopenBody') : t('returnBody')}
            submitLabel={act === 'reopen' ? t('reopen') : t('return')}
            onSubmit={submit}
        >
            <FormField label={t('explanation')} description={t('explanationHint')} required>
                <Textarea id="pm-timesheet-explanation" value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={TIMESHEET_LIMITS.explanationMax} />
            </FormField>
        </SettingsFormModal>
    );
}
