'use client';

/**
 * Where a person can reach support (owner decision 867) and see whether the product is up
 * (870). The root layout reads the deployment's two addresses and hands them down here, so
 * every page has them, the sign-in and the error page too. What it does not name is not shown.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { TextLink } from '@/components/ui/text-link';

interface Support {
    /** The address people write to. */
    readonly email?: string;
    /** The page, hosted elsewhere, that says whether the product is up. */
    readonly statusPage?: string;
}

const SupportContext = createContext<Support>({});

export function SupportProvider({ email, statusPage, children }: Support & { children: ReactNode }) {
    return <SupportContext.Provider value={{ email, statusPage }}>{children}</SupportContext.Provider>;
}

/** The two places; each is undefined where the deployment names none. */
export function useSupport(): Support {
    return useContext(SupportContext);
}

/** A link that opens a new email to support. `subject` is what the person would have to copy out otherwise. */
export function supportMailto(address: string, subject?: string): string {
    return `mailto:${address}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`;
}

/**
 * The line under a page a person can be stuck on. An error's number goes into the subject,
 * so support finds the fault without asking for it.
 */
export function SupportLine({ errorId, className }: { errorId?: string; className?: string }) {
    const t = useTranslations('common.support');
    const { email, statusPage } = useSupport();
    if (!email && !statusPage) return null;
    return (
        <p className={className} data-testid="support-line">
            {email ? (
                <>
                    {t('stuck')}{' '}
                    <TextLink external href={supportMailto(email, errorId && t('errorSubject', { id: errorId }))} tone="underline">
                        {email}
                    </TextLink>
                </>
            ) : null}
            {email && statusPage ? ' · ' : null}
            {statusPage ? (
                <TextLink external href={statusPage} target="_blank" rel="noopener noreferrer" tone="underline">
                    {t('status')}
                </TextLink>
            ) : null}
        </p>
    );
}
