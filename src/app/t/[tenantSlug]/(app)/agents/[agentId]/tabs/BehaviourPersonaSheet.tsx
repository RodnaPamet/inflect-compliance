'use client';

/**
 * Choose the persona an agent's first profile version starts from (agent
 * personas, Step 4; `docs/agent-personas.md`, owner decision D1).
 *
 * It only chooses: the persona then opens in the profile editor, which saves
 * it. Everything shown is the server's answer for THIS agent — which tools each
 * persona names that the agent is not granted, and whether an unedited adoption
 * files a purpose. A persona with missing tools can still be chosen, because a
 * person may want it without them; the row says which, and granting them is the
 * Tools tab's act (decision D2). A persona that learns its subject only through
 * document search says so where that is not offered or not granted, rather than
 * that it works without it.
 *
 * The purpose an adoption files is the persona's own English sentence, so a
 * reader in another language is shown that sentence beside the translated one.
 */
import { useLocale, useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/error-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { SkeletonCard } from '@/components/ui/skeleton';
import { Heading } from '@/components/ui/typography';
import { personaHasNoSubject } from '@/lib/agentic/personas/subject-source';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

import type { PersonaOption, PersonaOptions } from './behaviour-types';

export function BehaviourPersonaSheet({
    agentId,
    onClose,
    onChoose,
    onOpenTools,
}: {
    agentId: string;
    onClose: () => void;
    onChoose: (persona: PersonaOption) => void;
    onOpenTools?: () => void;
}) {
    const t = useTranslations('agents.behaviour');
    const locale = useLocale();
    // Read afresh each time it opens, and nothing is chosen from an older answer:
    // a person may be back from granting a tool, or from a persona that changed.
    const { data, error, isValidating, mutate } = useTenantSWR<PersonaOptions>(`/admin/agents/${agentId}/profile/personas`, {
        dedupingInterval: 0,
    });
    const title = t('persona.title');

    return (
        <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} title={title}>
            <Sheet.Header>
                <Sheet.Title>{title}</Sheet.Title>
                <Sheet.Description>{t('persona.description')}</Sheet.Description>
            </Sheet.Header>
            <Sheet.Body>
                {error ? (
                    <ErrorState title={t('persona.loadFailed')} onRetry={() => { void mutate(); }} />
                ) : !data ? (
                    <SkeletonCard lines={6} />
                ) : (
                    <div className="space-y-default">
                        {data.fillsPurpose ? (
                            <InlineNotice variant="info" data-testid="behaviour-persona-purpose">
                                {t('persona.fillsPurpose')}
                            </InlineNotice>
                        ) : null}
                        <ul className="divide-y divide-border-subtle" data-testid="behaviour-personas">
                            {data.personas.map((p) => (
                                <li key={p.key} className="space-y-tight py-default" data-testid={`behaviour-persona-${p.key}`}>
                                    <div className="flex flex-wrap items-start justify-between gap-compact">
                                        <div className="min-w-0 space-y-tight">
                                            <Heading level={3}>{t(`persona.name.${p.key}`)}</Heading>
                                            <p className="text-xs text-content-muted">
                                                {t(`persona.line.${p.line}`)} · {p.domains.map((d) => t(`persona.domain.${d}`)).join(', ')}
                                            </p>
                                        </div>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={data.blocked !== null || isValidating}
                                            aria-label={t('persona.useNamed', { name: t(`persona.name.${p.key}`) })}
                                            data-testid={`behaviour-persona-${p.key}-use`}
                                            onClick={() => onChoose(p)}
                                        >
                                            {t('persona.use')}
                                        </Button>
                                    </div>
                                    <p className="text-sm text-content-default">{t(`persona.about.${p.key}`)}</p>
                                    {data.fillsPurpose && locale !== 'en' ? (
                                        <p className="text-xs text-content-muted" lang="en" data-testid={`behaviour-persona-${p.key}-filed`}>
                                            {p.intendedPurpose}
                                        </p>
                                    ) : null}
                                    {p.ungrantedTools.length > 0 ? (
                                        <p className="text-xs text-content-muted" data-testid={`behaviour-persona-${p.key}-ungranted`}>
                                            {t('persona.ungranted', { count: p.ungrantedTools.length, total: p.input.toolNames.length })}{' '}
                                            <span className="break-words">{p.ungrantedTools.join(', ')}</span>
                                        </p>
                                    ) : null}
                                    {/* Where search is not offered at all, a grant would not help: the line below says that instead. */}
                                    {personaHasNoSubject(p.key, p.ungrantedTools) && !personaHasNoSubject(p.key, p.unavailableTools) ? (
                                        <p className="text-xs text-content-muted" data-testid={`behaviour-persona-${p.key}-ungranted-subject`}>
                                            {t('persona.ungrantedSubject')}
                                        </p>
                                    ) : null}
                                    {p.unavailableTools.length > 0 ? (
                                        <p className="text-xs text-content-muted" data-testid={`behaviour-persona-${p.key}-unavailable`}>
                                            {personaHasNoSubject(p.key, p.unavailableTools) ? (
                                                t('persona.unavailableSubject')
                                            ) : (
                                                <>
                                                    {t('persona.unavailable')}{' '}
                                                    <span className="break-words">{p.unavailableTools.join(', ')}</span>
                                                </>
                                            )}
                                        </p>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                        {onOpenTools && data.personas.some((p) => p.ungrantedTools.length > 0) ? (
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <p className="text-xs text-content-muted">{t('persona.grantHint')}</p>
                                <Button variant="secondary" size="sm" data-testid="behaviour-persona-open-tools" onClick={onOpenTools}>
                                    {t('persona.openTools')}
                                </Button>
                            </div>
                        ) : null}
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
