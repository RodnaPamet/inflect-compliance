'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { ASSISTANT_INSTRUCTIONS_MAX_CHARS } from '@/app-layer/ai/assistant/limits';
import type { MyAssistant } from '@/app-layer/usecases/assistant-profile';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { apiErrorReason } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

type Outcome = 'saved' | 'removed' | 'refused' | 'failed';

/** Only the person whose page it is sees it, and it says so where they write. */
export function MyAssistantClient({ initial }: { initial: MyAssistant }) {
    const t = useTranslations('assistant.mine');
    const apiUrl = useTenantApiUrl();
    const [mine, setMine] = useState(initial);
    const [text, setText] = useState(initial.instructions);
    const [saving, setSaving] = useState(false);
    const [outcome, setOutcome] = useState<Outcome | null>(null);

    const canWrite = mine.available && mine.instructionsAllowed;
    const length = text.trim().length;
    const tooLong = text.length > ASSISTANT_INSTRUCTIONS_MAX_CHARS;

    async function save(instructions: string) {
        setSaving(true);
        setOutcome(null);
        try {
            const res = await fetch(apiUrl('/assistant/profile'), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ instructions }),
            });
            const body: unknown = await res.json().catch(() => null);
            if (!res.ok) {
                setOutcome(apiErrorReason(body) === 'ASSISTANT_INSTRUCTIONS_REFUSED' ? 'refused' : 'failed');
                return;
            }
            const saved = body as MyAssistant;
            setMine(saved);
            setText(saved.instructions);
            setOutcome(saved.instructions === '' ? 'removed' : 'saved');
        } catch {
            setOutcome('failed');
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="space-y-section" data-testid="my-assistant-page">
            <BackAffordance />
            <PageHeader title={t('title')} description={t('description')} />

            <section className="max-w-3xl space-y-default">
                <div className="space-y-tight">
                    <Heading level={2}>{t('instructionsHeading')}</Heading>
                    <p className="text-sm text-content-muted">{t('instructionsIntro')}</p>
                </div>

                {!canWrite && (
                    <InlineNotice variant="info" data-testid="my-assistant-off">
                        {t(mine.instructions === '' ? 'instructionsOff' : 'instructionsOffKept')}
                    </InlineNotice>
                )}

                {canWrite ? (
                    <form
                        className="space-y-default"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void save(text);
                        }}
                    >
                        <FormField
                            label={t('instructionsLabel')}
                            description={t('counter', { count: text.length, max: ASSISTANT_INSTRUCTIONS_MAX_CHARS })}
                            error={tooLong ? t('tooLong', { max: ASSISTANT_INSTRUCTIONS_MAX_CHARS }) : undefined}
                        >
                            <Textarea
                                id="assistant-instructions"
                                rows={8}
                                value={text}
                                onChange={(e) => {
                                    setText(e.target.value);
                                    setOutcome(null);
                                }}
                                placeholder={t('placeholder')}
                            />
                        </FormField>
                        <div className="flex flex-wrap gap-tight">
                            <Button type="submit" variant="primary" disabled={saving || tooLong || length === 0 || text === mine.instructions}>
                                {t('save')}
                            </Button>
                            {mine.instructions !== '' && (
                                <Button type="button" variant="secondary" disabled={saving} onClick={() => void save('')}>
                                    {t('remove')}
                                </Button>
                            )}
                        </div>
                    </form>
                ) : (
                    mine.instructions !== '' && (
                        <div className="space-y-default">
                            <ShadedRow padding="xl">
                                <p className="whitespace-pre-wrap break-words text-sm text-content-default">{mine.instructions}</p>
                            </ShadedRow>
                            <Button type="button" variant="secondary" disabled={saving} onClick={() => void save('')}>
                                {t('remove')}
                            </Button>
                        </div>
                    )
                )}

                {outcome !== null && (
                    <InlineNotice variant={outcome === 'saved' || outcome === 'removed' ? 'success' : 'error'}>
                        <span data-testid="my-assistant-outcome">{t(outcome)}</span>
                    </InlineNotice>
                )}

                <p className="text-xs text-content-muted">{t('privacy')}</p>
            </section>
        </div>
    );
}
