'use client';

/**
 * The events a webhook sends (Islestone module A37d; Islestone's
 * `WebhooksSettings.tsx`, same licensor): every event of the automation
 * catalogue under the public name a receiver reads, grouped by what it is about,
 * each with its sentence.
 */
import { useTranslations } from 'next-intl';

import { Checkbox } from '@/components/ui/checkbox';
import { FieldGroup } from '@/components/ui/field-group';
import { WEBHOOK_PUBLIC_EVENT_NAMES, webhookEventGroups } from '@/lib/pm/webhooks/events';

const EVENT_GROUPS = webhookEventGroups();

export function WebhookEventsField({ chosen, onChange }: { chosen: readonly string[]; onChange: (eventNames: string[]) => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const tEvents = useTranslations('modules.pm.automations.events');
    const choose = (name: string, on: boolean) => onChange(on ? [...new Set([...chosen, name])] : chosen.filter((e) => e !== name));
    return (
        <FieldGroup title={t('events')} gap="sm">
            {EVENT_GROUPS.map(({ group, events }) => (
                <div key={group} role="group" aria-label={group} className="space-y-tight">
                    <p className="font-mono text-xs text-content-muted" aria-hidden>
                        {group}
                    </p>
                    {events.map((name) => (
                        <label key={name} htmlFor={`pm-webhook-event-${name}`} className="flex items-start gap-tight text-sm">
                            <Checkbox id={`pm-webhook-event-${name}`} checked={chosen.includes(name)} onCheckedChange={(c) => choose(name, c === true)} />
                            <span className="min-w-0">
                                <span className="break-all font-mono">{WEBHOOK_PUBLIC_EVENT_NAMES[name]}</span>
                                <span className="block text-content-muted">{tEvents(name)}</span>
                            </span>
                        </label>
                    ))}
                </div>
            ))}
        </FieldGroup>
    );
}
