'use client';

/**
 * An address as the SAF-T file holds it, part by part (Inflect Business P19).
 * Only the town and the country are required. A Bulgarian area belongs to a
 * Bulgarian address, so another country takes it away.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { SAFT_AREAS, type SaftAddress } from '@/lib/erp/saft/contract';
import { countryOptions } from '@/lib/erp/saft/saft-ui';
import { ChoiceField, FieldGroup, TextField } from './fields';
import type { ErrorOf } from './use-saft-send';

export type AddressDraft = { [K in keyof SaftAddress]: string };

export function addressDraftOf(address: SaftAddress | null, country: string): AddressDraft {
    const text = (v: string | null | undefined) => v ?? '';
    return {
        street: text(address?.street),
        number: text(address?.number),
        detail: text(address?.detail),
        building: text(address?.building),
        city: text(address?.city),
        postalCode: text(address?.postalCode),
        region: text(address?.region),
        country: address?.country ?? country,
    };
}

export function addressOfDraft(draft: AddressDraft): SaftAddress {
    const kept = (v: string) => (v.trim() === '' ? null : v);
    return {
        street: kept(draft.street),
        number: kept(draft.number),
        detail: kept(draft.detail),
        building: kept(draft.building),
        city: draft.city,
        postalCode: kept(draft.postalCode),
        region: draft.country === 'BG' ? kept(draft.region) : null,
        country: draft.country,
    };
}

/** The parts written after one another, for a page. */
export function addressLine(a: SaftAddress, country: string): string {
    const street = [a.street, a.number].filter(Boolean).join(' ');
    const town = [a.postalCode, a.city].filter(Boolean).join(' ');
    return [street, a.building, a.detail, town, a.region ? (SAFT_AREAS[a.region] ?? a.region) : null, country].filter(Boolean).join(', ');
}

const NO_AREA = 'NONE';

export function AddressFields({ id, value, onChange, errorOf }: { id: string; value: AddressDraft; onChange: (value: AddressDraft) => void; errorOf: ErrorOf }) {
    const t = useTranslations('modules.erp.saft');
    const locale = useLocale();
    const countries = useMemo(() => countryOptions(locale), [locale]);
    const areas = useMemo(
        () => [
            { value: NO_AREA, label: t('address.noArea') },
            ...Object.entries(SAFT_AREAS).map(([code, name]) => ({ value: code, label: name })).sort((a, b) => a.label.localeCompare(b.label, 'bg')),
        ],
        [t],
    );
    const text = (key: keyof AddressDraft, label: Parameters<typeof t>[0], max: number, optional = true) => (
        <TextField
            id={`${id}-${key}`}
            label={t(label)}
            value={value[key]}
            max={max}
            optional={optional}
            error={errorOf(`address.${key}`)}
            onChange={(next) => onChange({ ...value, [key]: next })}
        />
    );
    return (
        <FieldGroup id={id} title={t('address.title')}>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <ChoiceField
                    id={`${id}-country`}
                    label={t('field.addressCountry')}
                    options={countries}
                    value={value.country}
                    error={errorOf('address.country')}
                    onChange={(country) => onChange({ ...value, country, region: country === 'BG' ? value.region : '' })}
                    search
                />
                {text('city', 'field.addressCity', 35, false)}
                {text('postalCode', 'field.addressPostalCode', 18)}
                {value.country === 'BG' && (
                    <ChoiceField
                        id={`${id}-region`}
                        label={t('field.addressRegion')}
                        options={areas}
                        value={value.region || NO_AREA}
                        error={errorOf('address.region')}
                        onChange={(region) => onChange({ ...value, region: region === NO_AREA ? '' : region })}
                        optional
                        search
                    />
                )}
                {text('street', 'field.addressStreet', 70)}
                {text('number', 'field.addressNumber', 18)}
                {text('building', 'field.addressBuilding', 35)}
                {text('detail', 'field.addressDetail', 70)}
            </div>
        </FieldGroup>
    );
}
