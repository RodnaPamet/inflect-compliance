'use client';

/**
 * Where a person can reach support (owner decision 867). The root layout reads the
 * deployment's address and hands it down here, so every page has it, the sign-in and the
 * error page too. With none named nothing below shows anything.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { TextLink } from '@/components/ui/text-link';

const SupportEmailContext = createContext<string | undefined>(undefined);

export function SupportEmailProvider({ address, children }: { address: string | undefined; children: ReactNode }) {
    return <SupportEmailContext.Provider value={address}>{children}</SupportEmailContext.Provider>;
}

/** The address, or undefined where the deployment names none. */
export function useSupportEmail(): string | undefined {
    return useContext(SupportEmailContext);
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
    const address = useSupportEmail();
    if (!address) return null;
    return (
        <p className={className} data-testid="support-line">
            {t('stuck')}{' '}
            <TextLink external href={supportMailto(address, errorId && t('errorSubject', { id: errorId }))} tone="underline">
                {address}
            </TextLink>
        </p>
    );
}
