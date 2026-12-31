'use client';

/**
 * First questions for an empty conversation (Islestone module 6.4a): what the
 * assistant can say about the page behind it, or about the compliance data
 * where no module has a question of its own and the assistant is about that
 * data for this person (6.4d). Each is offered to a person who
 * holds the key its answer reads with, and is put in the box, never sent: an
 * answer costs one of the workspace's requests for the day.
 */
import { useTranslations } from 'next-intl';

import { useHeldModules } from '@/components/modules/use-held-modules';
import { Button } from '@/components/ui/button';
import { moduleAssistantsFor, moduleStartersOn } from '@/lib/modules/assistant';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { useTenantContext } from '@/lib/tenant-context-provider';

const COMPLIANCE_STARTERS = [
    { key: 'controlsWithoutEvidence', permission: 'controls.view' },
    { key: 'highestRisks', permission: 'risks.view' },
    { key: 'evidenceExpiring', permission: 'evidence.view' },
] as const;

interface AssistantStartersProps {
    /** The page the person is on, `/t/<slug>` included or not. */
    route: string;
    /** The kind of record open in a sheet over it, when there is one. */
    beside: string | null;
    onPick: (question: string) => void;
}

export function AssistantStarters({ route, beside, onPick }: AssistantStartersProps) {
    const t = useTranslations('assistant');
    // A starter's text is the module's own, so its key is known only here.
    const tOf = useTranslations();
    const { appPermissions, assistant } = useTenantContext();
    const held = useHeldModules();
    const holds = (key: string): boolean => holdsDottedKey(appPermissions, key);

    const ofModule = moduleStartersOn(route.replace(/^\/t\/[^/]+/, ''), beside, moduleAssistantsFor(held, holds), holds);
    const keys = ofModule
        ? ofModule.starters.map((s) => `${ofModule.texts}.starters.${s.key}`)
        : COMPLIANCE_STARTERS.filter((s) => assistant?.compliance && holds(s.permission)).map((s) => `assistant.starters.${s.key}`);
    if (keys.length === 0) return null;

    return (
        <ul aria-label={t('startersLabel')} className="flex flex-col items-center gap-tight" data-testid="assistant-starters">
            {keys.map((key) => {
                const question = tOf(key as Parameters<typeof tOf>[0]);
                return (
                    <li key={key}>
                        <Button
                            type="button"
                            variant="secondary"
                            className="h-auto min-h-7 py-1.5"
                            textWrapperClassName="whitespace-normal"
                            onClick={() => onPick(question)}
                        >
                            {question}
                        </Button>
                    </li>
                );
            })}
        </ul>
    );
}
