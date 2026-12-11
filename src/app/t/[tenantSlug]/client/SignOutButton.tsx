'use client';

import { signOut } from 'next-auth/react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

/**
 * Sign out from the Client's frame, which has no product shell to carry one. A
 * client call to NextAuth rather than a server action: a server action POSTs to
 * this page's path, and the edge refuses every write in the namespace until
 * Phase 3 adds its own (Infleqt Audit 2a).
 */
export function SignOutButton() {
    const t = useTranslations('clientArea');
    return (
        <Button type="button" variant="secondary" onClick={() => void signOut({ callbackUrl: '/login' })}>
            {t('signOut')}
        </Button>
    );
}
