'use client';

/**
 * Choosing one of НАП's codes (Inflect Business P19). The chart of accounts
 * and the tax codes are short enough to load with the form; the units are
 * asked for by a word; goods take the eight digits of their customs
 * classification, which only the server can look up.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { SaftMappingKind } from '@/lib/erp/saft/contract';
import { SAFT_ASSET_CATEGORIES, SAFT_SERVICE_CODE, saftUnitsPath, type SaftUnitsWire } from '@/lib/erp/saft/saft-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ChoiceField, TextField } from './fields';
import { useCodeWords } from './use-code-words';

type Option = { value: string; label: string };

interface Props {
    id: string;
    value: string;
    onChange: (value: string) => void;
}

export function CodeChoice({ kind, name, ...props }: Props & { kind: SaftMappingKind; name: string | null }) {
    if (kind === 'UNIT') return <UnitChoice {...props} name={name} />;
    if (kind === 'ITEM_COMMODITY') return <CommodityChoice {...props} />;
    if (kind === 'ASSET_CATEGORY') return <CategoryChoice {...props} />;
    return <ListChoice key={kind} kind={kind} {...props} />;
}

async function loadList(kind: 'ACCOUNT' | 'VAT_TREATMENT'): Promise<Option[]> {
    if (kind === 'ACCOUNT') {
        const { NRA_ACCOUNTS } = await import('@/lib/erp/saft/codes-accounts');
        return NRA_ACCOUNTS.map(([value, words]) => ({ value, label: `${value} · ${words}` }));
    }
    const { SAFT_TAX_CODES } = await import('@/lib/erp/saft/codes-tax');
    return SAFT_TAX_CODES.filter((c) => c.taxType === '100').map((c) => ({ value: c.code, label: `${c.code} · ${c.description}` }));
}

function ListChoice({ id, kind, value, onChange }: Props & { kind: 'ACCOUNT' | 'VAT_TREATMENT' }) {
    const t = useTranslations('modules.erp.saft');
    const [options, setOptions] = useState<Option[] | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let live = true;
        loadList(kind).then(
            (list) => live && setOptions(list),
            () => live && setFailed(true),
        );
        return () => {
            live = false;
        };
    }, [kind]);
    if (failed) return <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>;
    return <ChoiceField id={`${id}-target`} label={t(`codes.target.${kind}`)} options={options ?? undefined} value={value} onChange={onChange} search />;
}

function UnitChoice({ id, value, name, onChange }: Props & { name: string | null }) {
    const t = useTranslations('modules.erp.saft');
    const [words, setWords] = useState('');
    const [picked, setPicked] = useState<ComboboxOption | null>(value ? { value, label: name ? `${value} · ${name}` : value } : null);
    const term = words.trim();
    const read = useTenantSWR<SaftUnitsWire>(term.length >= 2 ? saftUnitsPath(term) : null);
    const options = useMemo<ComboboxOption[]>(() => (term.length >= 2 ? (read.data?.items ?? []) : []).map((u) => ({ value: u.code, label: `${u.code} · ${u.name}` })), [term, read.data]);
    return (
        <FormField label={t('codes.target.UNIT')} description={t('codes.unitHint')} required>
            <Combobox
                id={`${id}-target`}
                options={options}
                selected={value ? picked : null}
                setSelected={(o) => {
                    if (!o) return;
                    setPicked({ value: o.value, label: o.label });
                    onChange(o.value);
                }}
                onSearchChange={setWords}
                shouldFilter={false}
                loading={read.isLoading}
                emptyState={term.length < 2 ? t('codes.unitType') : read.error ? t('loadFailed') : t('codes.unitNone')}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}

function CommodityChoice({ id, value, onChange }: Props) {
    const t = useTranslations('modules.erp.saft');
    const [service, setService] = useState(value === SAFT_SERVICE_CODE);
    // Cleared by the form around it: neither goods nor a service any more.
    const isService = service && value !== '';
    return (
        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
            <ChoiceField
                id={`${id}-item`}
                label={t('codes.itemIs')}
                options={[
                    { value: 'GOODS', label: t('codes.goods') },
                    { value: 'SERVICE', label: t('codes.service') },
                ]}
                value={isService ? 'SERVICE' : 'GOODS'}
                onChange={(next) => {
                    setService(next === 'SERVICE');
                    onChange(next === 'SERVICE' ? SAFT_SERVICE_CODE : '');
                }}
            />
            {!isService && <TextField id={`${id}-target`} label={t('codes.target.ITEM_COMMODITY')} description={t('codes.commodityHint')} value={value} max={8} onChange={onChange} />}
        </div>
    );
}

function CategoryChoice({ id, value, onChange }: Props) {
    const t = useTranslations('modules.erp.saft');
    const { targetWords } = useCodeWords('ASSET_CATEGORY');
    return (
        <ChoiceField
            id={`${id}-target`}
            label={t('codes.target.ASSET_CATEGORY')}
            options={Object.keys(SAFT_ASSET_CATEGORIES).map((code) => ({ value: code, label: targetWords(code, null) }))}
            value={value}
            onChange={onChange}
        />
    );
}
