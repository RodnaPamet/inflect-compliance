'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useSignOut } from '@/lib/hooks/use-sign-out';

/**
 * Sign out from the Client's frame, which has no product shell to carry one. A
 * client call to NextAuth rather than a server action: a server action POSTs to
 * this page's path, and the edge refuses every write in the namespace until
 * Phase 3 adds its own (Infleqt Audit 2a).
 */
export function SignOutButton() {
    const t = useTranslations('clientArea');
    const signOut = useSignOut();
    return (
        <Button type="button" variant="secondary" onClick={() => void signOut()}>
            {t('signOut')}
        </Button>
    );
}
