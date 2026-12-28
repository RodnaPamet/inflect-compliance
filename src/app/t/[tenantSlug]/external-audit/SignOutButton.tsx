'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useSignOut } from '@/lib/hooks/use-sign-out';

/**
 * Sign out from the external-audit frame. A client call to NextAuth rather than
 * a server action: a server action POSTs to this page's path, and the edge
 * refuses every write in the namespace (#6041).
 */
export function SignOutButton() {
    const t = useTranslations('externalAudit');
    const signOut = useSignOut();
    return (
        <Button type="button" variant="secondary" className="w-full" onClick={() => void signOut()}>
            {t('signOut')}
        </Button>
    );
}
