'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { ASSISTANT_MEMORY_FACT_MAX_CHARS } from '@/app-layer/ai/assistant/limits';
import { MEMORY_REFUSALS, type MemoryRefusal } from '@/app-layer/ai/assistant/memory';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { MEMORIES, type MemoryWire } from './memory-wire';

/** The refusal an answer names, or `null` for a failure of any other kind. */
function refusalIn(body: unknown): MemoryRefusal | null {
    const said = (body as { error?: { details?: { refusal?: unknown } } } | null)?.error?.details?.refusal;
    return MEMORY_REFUSALS.find((r) => r === said) ?? null;
}

/** Say one remembered fact otherwise. */
export function EditMemoryDialog({ memory, onClose, onSaved }: { memory: MemoryWire; onClose: () => void; onSaved: () => void }) {
    const t = useTranslations('assistant.mine');
    const apiUrl = useTenantApiUrl();
    const [text, setText] = useState(memory.text);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState<MemoryRefusal | 'FAILED' | null>(null);
    const clean = text.trim();

    async function save() {
        setSaving(true);
        setFailed(null);
        const res = await fetch(apiUrl(`${MEMORIES}/${memory.id}`), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: clean }),
        }).catch(() => null);
        if (res?.ok) {
            onSaved();
            onClose();
            return;
        }
        setFailed(refusalIn(await res?.json().catch(() => null)) ?? 'FAILED');
        setSaving(false);
    }

    return (
        <Modal showModal setShowModal={onClose} title={t('memory.editTitle')} description={t('memory.editDescription')}>
            <Modal.Header title={t('memory.editTitle')} description={t('memory.editDescription')} />
            <Modal.Form
                onSubmit={(e) => {
                    e.preventDefault();
                    void save();
                }}
            >
                <Modal.Body>
                    <FormField
                        label={t('memory.editLabel')}
                        description={t('counter', { count: clean.length, max: ASSISTANT_MEMORY_FACT_MAX_CHARS })}
                        error={failed === null ? undefined : failed === 'FAILED' ? t('memory.saveFailed') : t(`memory.reason.${failed}`)}
                    >
                        <Textarea id="assistant-memory-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} />
                    </FormField>
                </Modal.Body>
                <Modal.Actions>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t('memory.cancel')}
                    </Button>
                    <Button type="submit" variant="primary" disabled={saving || clean === '' || clean === memory.text || clean.length > ASSISTANT_MEMORY_FACT_MAX_CHARS}>
                        {t('memory.editSave')}
                    </Button>
                </Modal.Actions>
            </Modal.Form>
        </Modal>
    );
}
