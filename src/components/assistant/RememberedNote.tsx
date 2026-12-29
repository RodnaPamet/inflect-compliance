'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/**
 * That something the person has just said is remembered, in their own words, and
 * the way to take it back. Undo deletes it at once: it was kept before they
 * could be asked, so nothing waits here. The conversation holds that it is gone,
 * because this note is drawn anew each time the window opens.
 */
export function RememberedNote({ id, text, undone, onUndone }: { id: string; text: string; undone?: boolean; onUndone: (id: string) => void }) {
    const t = useTranslations('assistant.remembered');
    const apiUrl = useTenantApiUrl();
    const [state, setState] = useState<'kept' | 'undoing' | 'failed'>('kept');

    async function undo() {
        setState('undoing');
        const res = await fetch(apiUrl(`/assistant/memories/${id}`), { method: 'DELETE' }).catch(() => null);
        if (res?.ok) onUndone(id);
        else setState('failed');
    }

    return (
        <div className="flex flex-wrap items-center justify-between gap-tight rounded-md border border-border-subtle bg-bg-subtle p-3" data-testid="assistant-remembered">
            <p className="min-w-0 flex-1 basis-48 break-words text-xs text-content-muted" role="status">
                {t(undone ? 'undone' : state === 'failed' ? state : 'kept', { text })}
            </p>
            {!undone && (
                <Button type="button" variant="ghost" size="sm" disabled={state === 'undoing'} onClick={() => void undo()}>
                    {t('undo')}
                </Button>
            )}
        </div>
    );
}
