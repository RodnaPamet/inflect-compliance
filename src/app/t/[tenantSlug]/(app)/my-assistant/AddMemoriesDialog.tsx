'use client';

import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { ASSISTANT_MEMORY_FACT_MAX_CHARS } from '@/app-layer/ai/assistant/limits';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { parseFactLines } from '@/lib/agentic/memory/starting-facts';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { MEMORIES, type MemoriesAddedWire } from './memory-wire';

/** What the route takes at a time, and of one line. A line it takes may still be refused, by its own reason. */
const LINES_MAX = 100;
const LINE_MAX_CHARS = 2_000;

/**
 * Add facts, a line each: written here, or brought from another assistant with
 * the request to copy. The server says of each whether it can be remembered,
 * and only then is anything kept.
 */
export function AddMemoriesDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
    const t = useTranslations('assistant.mine.memory');
    const apiUrl = useTenantApiUrl();
    const [text, setText] = useState('');
    const [checked, setChecked] = useState<MemoriesAddedWire | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const lines = useMemo(() => parseFactLines(text), [text]);
    const listError = lines.length > LINES_MAX ? t('tooMany', { count: lines.length, max: LINES_MAX }) : lines.some((l) => l.length > LINE_MAX_CHARS) ? t('lineTooLong', { max: ASSISTANT_MEMORY_FACT_MAX_CHARS }) : undefined;
    const accepted = checked?.facts.filter((f) => f.ok) ?? [];
    const refused = checked?.facts.flatMap((f) => (f.ok ? [] : [f])) ?? [];

    async function send(facts: readonly string[], preview: boolean) {
        setBusy(true);
        setFailed(false);
        const res = await fetch(apiUrl(MEMORIES), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ facts, preview }),
        }).catch(() => null);
        const answer = res?.ok ? ((await res.json().catch(() => null)) as MemoriesAddedWire | null) : null;
        setBusy(false);
        if (answer === null) setFailed(true);
        else if (preview) setChecked(answer);
        else {
            onAdded();
            // Something moved since the check: what was left out is said, not lost.
            if (answer.facts.some((f) => !f.ok)) setChecked({ ...answer, facts: answer.facts.filter((f) => !f.ok) });
            else onClose();
        }
    }

    return (
        <Modal showModal setShowModal={onClose} title={t('addTitle')} description={t('addDescription')}>
            <Modal.Header title={t('addTitle')} description={t('addDescription')} />
            <Modal.Body>
                {checked === null ? (
                    <div className="space-y-default">
                        <FormField label={t('factsLabel')} description={t('factsHint', { max: ASSISTANT_MEMORY_FACT_MAX_CHARS })} error={listError}>
                            <Textarea id="assistant-memory-facts" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('factsPlaceholder')} />
                        </FormField>
                        <div className="space-y-tight">
                            <Heading level={3}>{t('importTitle')}</Heading>
                            <p className="text-sm text-content-muted">{t('importIntro')}</p>
                            <ShadedRow className="flex items-start justify-between gap-tight">
                                <p className="min-w-0 break-words text-sm text-content-default">{t('importPrompt')}</p>
                                <CopyButton value={t('importPrompt')} label={t('importCopy')} />
                            </ShadedRow>
                        </div>
                    </div>
                ) : (
                    <div className="space-y-default" data-testid="assistant-memory-check">
                        <p className="text-sm font-medium text-content-emphasis" role="status">
                            {t('checked', { count: accepted.length })}
                        </p>
                        {accepted.length > 0 && (
                            <ul className="space-y-tight">
                                {accepted.map((f, i) => (
                                    <ShadedRow as="li" key={i}>
                                        <p className="break-words text-sm text-content-default">{f.text}</p>
                                    </ShadedRow>
                                ))}
                            </ul>
                        )}
                        {refused.length > 0 && (
                            <div className="space-y-tight">
                                <Heading level={3}>{t('refusedTitle')}</Heading>
                                <ul className="space-y-tight" data-testid="assistant-memory-refused">
                                    {refused.map((f, i) => (
                                        <ShadedRow as="li" key={i} className="space-y-tight">
                                            <p className="break-words text-sm text-content-default">{f.text}</p>
                                            <p className="text-xs text-content-warning">{t(`reason.${f.reason}`)}</p>
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                )}
                {failed && (
                    <InlineNotice variant="error" className="mt-default">
                        {t('addFailed')}
                    </InlineNotice>
                )}
            </Modal.Body>
            <Modal.Actions>
                {/* Two buttons, not one that changes: a second click of a double click must not press both. */}
                <Button key={checked === null ? 'cancel' : 'back'} type="button" variant="ghost" disabled={busy} onClick={checked === null ? onClose : () => setChecked(null)}>
                    {t(checked === null ? 'cancel' : 'back')}
                </Button>
                <Button
                    key={checked === null ? 'check' : 'save'}
                    type="button"
                    variant="primary"
                    disabled={busy || (checked === null ? lines.length === 0 || listError !== undefined : accepted.length === 0)}
                    onClick={() => void (checked === null ? send(lines, true) : send(accepted.map((f) => f.text), false))}
                >
                    {checked === null ? t('check') : t('save', { count: accepted.length })}
                </Button>
            </Modal.Actions>
        </Modal>
    );
}
