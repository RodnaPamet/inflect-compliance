'use client';

/** The person who answers for a submission until it is settled (Inflect Business P19). */
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { UserCombobox } from '@/components/ui/user-combobox';
import { useTenantContext } from '@/lib/tenant-context-provider';

export function OwnerField({ id, value, onChange }: { id: string; value: string | null; onChange: (userId: string | null) => void }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    return (
        <FormField label={t('erp.filings.calendar.colOwner')} description={t('erp.filings.attempt.ownerHint')} required>
            <UserCombobox id={id} tenantSlug={tenantSlug} seatsOf="ERP" selectedId={value} onChange={(userId) => onChange(userId)} required forceDropdown matchTriggerWidth />
        </FormField>
    );
}
