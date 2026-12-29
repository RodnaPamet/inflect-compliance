'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import type { MyAssistant } from '@/app-layer/usecases/assistant-profile';
import { SettingRow } from '@/components/layout/SettingRow';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** One of the person's own switches. Off deletes nothing. */
export function OwnSwitch({
    mine,
    onChange,
    field,
    title,
    description,
}: {
    mine: MyAssistant;
    onChange: (mine: MyAssistant) => void;
    field: 'savesChats' | 'usesMemory';
    title: string;
    description: string;
}) {
    const t = useTranslations('assistant.mine.switch');
    const apiUrl = useTenantApiUrl();
    const [switching, setSwitching] = useState(false);
    const [failed, setFailed] = useState(false);
    const on = mine[field];

    async function change() {
        setSwitching(true);
        setFailed(false);
        const res = await fetch(apiUrl('/assistant/profile'), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [field]: !on }),
        }).catch(() => null);
        const saved = res?.ok ? ((await res.json().catch(() => null)) as MyAssistant | null) : null;
        if (saved === null) setFailed(true);
        else onChange(saved);
        setSwitching(false);
    }

    return (
        <>
            <ShadedRow padding="xl">
                <SettingRow
                    title={<span className="text-sm font-medium text-content-emphasis">{title}</span>}
                    titleAdornment={<StatusBadge variant={on ? 'success' : 'neutral'}>{t(on ? 'on' : 'off')}</StatusBadge>}
                    description={description}
                    control={
                        <Button variant="secondary" disabled={switching} onClick={() => void change()} data-testid={`my-assistant-switch-${field}`}>
                            {t(on ? 'turnOff' : 'turnOn')}
                        </Button>
                    }
                />
            </ShadedRow>
            {failed && <InlineNotice variant="error">{t('failed')}</InlineNotice>}
        </>
    );
}
