'use client';

/**
 * An audit firm's settings page (Infleqt Audit 1a): the firm itself, read
 * only. The organization's name and address are set by the platform operator
 * when the firm is set up; the product it runs is the operator's too. Firm
 * settings that belong here arrive in later steps.
 */
import { useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { SettingRow } from '@/components/layout/SettingRow';
import { useOrgContext } from '@/lib/org-context-provider';
import { AUDIT_BRAND_NAME } from '@/lib/edition/brand';

export function FirmDetailsCard({ orgSlug }: { orgSlug: string }) {
    const t = useTranslations('org.settings.firm');
    const { orgName } = useOrgContext();
    return (
        <Card data-testid="org-firm-details">
            <div className="space-y-default">
                <SettingRow title={t('name')} description={orgName} />
                <SettingRow title={t('address')} description={`/org/${orgSlug}`} />
                <SettingRow title={t('product')} description={AUDIT_BRAND_NAME} />
            </div>
        </Card>
    );
}
