'use client';

/**
 * The two fields of a new organization. The server's schema
 * (`CreateOrganizationInput`) is the authority; the checks here only save a
 * round trip. The short name is typed, never filled in from the name: it is in
 * every address of the organization and can never be changed.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { refreshSessionClaims } from '@/lib/auth/refresh-session-claims';
import { cn } from '@inflect/ui/lib/cn';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function NewOrganizationForm() {
    const t = useTranslations('tenants.newOrganization');
    const tf = useTranslations('org.newTenant');
    const router = useRouter();
    const [name, setName] = useState('');
    const [slug, setSlug] = useState('');
    const [asked, setAsked] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    const shortName = slug.trim().toLowerCase();
    const nameError = name.trim() ? undefined : tf('nameRequired');
    const slugError = !shortName ? tf('slugRequired') : shortName.length > 1 && SLUG_RE.test(shortName) ? undefined : tf('slugInvalid');

    async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        setAsked(true);
        if (nameError || slugError || submitting) return;
        setSubmitting(true);
        setFailure(null);
        try {
            const res = await fetch('/api/org', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ name: name.trim(), slug: shortName }),
            });
            if (res.ok) {
                // The edge admits /org/<slug> from the session's claims.
                await refreshSessionClaims();
                router.push(`/org/${shortName}`);
                return;
            }
            setFailure(res.status === 409 ? t('taken') : t('failed'));
        } catch {
            setFailure(t('failed'));
        }
        setSubmitting(false);
    }

    return (
        <form onSubmit={onSubmit} noValidate data-testid="new-organization-form" className={cn(cardVariants(), 'space-y-default')}>
            <FormField label={tf('nameLabel')} description={t('nameDesc')} error={asked ? nameError : undefined} required>
                <Input name="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={120} />
            </FormField>
            <FormField label={t('slugLabel')} description={t('slugDesc')} error={asked ? slugError : undefined} required>
                <Input
                    name="slug"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={64}
                />
            </FormField>
            {failure !== null && (
                <p role="alert" className="text-sm text-content-error">
                    {failure}
                </p>
            )}
            <Button type="submit" variant="secondary" className="w-full" disabled={submitting}>
                {submitting ? tf('creating') : t('create')}
            </Button>
        </form>
    );
}
