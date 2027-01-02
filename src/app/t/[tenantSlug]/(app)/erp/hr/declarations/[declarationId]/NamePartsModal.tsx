'use client';

/** The family name and initials as form 1 takes them, stated by a person: a full name is never divided by guessing (Inflect Business P24). */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type { DeclarationNameView } from '@/app-layer/usecases/erp/hr/declarations/details';
import type { PersonRef } from '@/app-layer/usecases/erp/hr/declarations/views';
import { namePartsPath } from '@/lib/erp/declarations/declarations-ui';
import { CYRILLIC_FAMILY_NAME, CYRILLIC_INITIALS } from '@/lib/erp/declarations/record';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { InlineNotice } from '@/components/ui/inline-notice';
import { HrDialog } from '../../HrDialog';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';

export function NamePartsModal({ who, onDone, onClose }: { who: PersonRef; onDone: () => void; onClose: () => void }) {
    const { t } = useDeclarationWords();
    const { data, error, mutate } = useTenantSWR<{ name: DeclarationNameView | null }>(namePartsPath(who.employmentId), { keepPreviousData: false, revalidateOnFocus: false });
    if (error && !data) {
        return (
            <InlineNotice variant="error" id="erp-declaration-name-error" onDismiss={onClose}>
                {t('erp.hr.common.loadFailed')}
            </InlineNotice>
        );
    }
    // The dialog holds the version it opened with, so it opens once that is known.
    return data ? <NameForm who={who} name={data.name} onReread={() => void mutate()} onDone={onDone} onClose={onClose} /> : null;
}

function NameForm({ who, name, onReread, onDone, onClose }: { who: PersonRef; name: DeclarationNameView | null; onReread: () => void; onDone: () => void; onClose: () => void }) {
    const { t, person } = useDeclarationWords();
    const send = useDeclarationSend();
    const [familyName, setFamilyName] = useState(name?.familyName ?? '');
    const [initials, setInitials] = useState(name?.initials ?? '');
    return (
        <HrDialog
            id="erp-declaration-name"
            title={t('erp.declarations.name.title')}
            description={t('erp.declarations.name.desc', { name: person(who) })}
            submitLabel={t('erp.declarations.name.submit')}
            version={name?.version ?? null}
            send={(expectedVersion) => {
                if (!familyName.trim()) return t('erp.declarations.name.familyMissing');
                const letters = initials.replace(/[\s.]/g, '');
                if (!CYRILLIC_FAMILY_NAME.test(familyName.trim())) return t('erp.declarations.name.familyNotCyrillic');
                if (!CYRILLIC_INITIALS.test(letters)) return t('erp.declarations.name.initialsWrong');
                return send(namePartsPath(who.employmentId), { familyName: familyName.trim(), initials: letters, expectedVersion }, 'PUT');
            }}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
        >
            <FormField label={t('erp.declarations.name.family')} required>
                <Input id="erp-declaration-name-family" value={familyName} maxLength={100} autoComplete="off" onChange={(e) => setFamilyName(e.target.value)} />
            </FormField>
            <FormField label={t('erp.declarations.name.initials')} description={t('erp.declarations.name.initialsHint')} required>
                <Input id="erp-declaration-name-initials" value={initials} maxLength={5} autoComplete="off" onChange={(e) => setInitials(e.target.value)} />
            </FormField>
        </HrDialog>
    );
}
