'use client';

/**
 * The company's place in a group (Inflect Business P19). A company inside a
 * group names who leads it; one that leads a group or stands alone names
 * nobody, so the names are asked for only where the file takes them.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { SAFT_GROUP_POSITIONS, type SaftProfile } from '@/lib/erp/saft/contract';
import { SAFT_PARENTS_MAX, type SaftParent } from '@/lib/erp/saft/profile-rules';
import { countryOptions } from '@/lib/erp/saft/saft-ui';
import { ChoiceField, FieldGroup, TextField } from './fields';
import type { ErrorOf } from './use-saft-send';

type Position = SaftProfile['groupPosition'];
/** One leading company in the form, with a key of its own so removing one keeps the others' fields. */
export interface ParentDraft {
    readonly key: number;
    readonly place: SaftParent['place'];
    readonly name: string;
    readonly companyNumber: string;
    readonly nameCyrillic: string;
    readonly nameLatin: string;
    readonly country: string;
}

const EMPTY = { name: '', companyNumber: '', nameCyrillic: '', nameLatin: '', country: '' };
export const parentDraftsOf = (parents: readonly SaftParent[]): ParentDraft[] => parents.map((p, key) => ({ ...EMPTY, key, ...p }));
export const namesParents = (position: Position) => position === 3 || position === 4;

export function parentsOfDrafts(position: Position, drafts: readonly ParentDraft[]): SaftParent[] {
    if (!namesParents(position)) return [];
    return drafts.map((d) =>
        d.place === 'BG'
            ? { place: 'BG', name: d.name, companyNumber: d.companyNumber }
            : { place: 'ABROAD', nameCyrillic: d.nameCyrillic, nameLatin: d.nameLatin, country: d.country },
    );
}

const NOT_BULGARIA = new Set(['BG']);

export function CompanyGroupFields({
    id,
    position,
    parents,
    onPosition,
    onParents,
    errorOf,
}: {
    id: string;
    position: Position;
    parents: readonly ParentDraft[];
    onPosition: (position: Position) => void;
    onParents: (parents: ParentDraft[]) => void;
    errorOf: ErrorOf;
}) {
    const t = useTranslations('modules.erp.saft');
    const locale = useLocale();
    const countries = useMemo(() => countryOptions(locale, NOT_BULGARIA), [locale]);
    const add = (list: readonly ParentDraft[]) => [...list, { ...EMPTY, key: list.reduce((n, p) => Math.max(n, p.key + 1), 0), place: 'BG' as const }];
    const change = (key: number, part: Partial<ParentDraft>) => onParents(parents.map((p) => (p.key === key ? { ...p, ...part } : p)));
    return (
        <FieldGroup id={id} title={t('group.title')}>
            <ChoiceField
                id={`${id}-position`}
                label={t('field.groupPosition')}
                options={SAFT_GROUP_POSITIONS.map((p) => ({ value: String(p), label: t(`group.position.p${p}`) }))}
                value={String(position)}
                error={errorOf('groupPosition')}
                onChange={(value) => {
                    const next = SAFT_GROUP_POSITIONS.find((p) => String(p) === value) ?? position;
                    onPosition(next);
                    if (namesParents(next) && parents.length === 0) onParents(add([]));
                }}
            />
            {namesParents(position) && (
                <div className="space-y-default">
                    <p className="text-sm text-content-muted">{t('group.parentsHint')}</p>
                    {errorOf('parents') && (
                        <p className="text-sm text-content-error" role="alert">
                            {t('group.parentsNeeded')}
                        </p>
                    )}
                    <ul className="space-y-compact">
                        {parents.map((p, i) => {
                            const at = `${id}-parent-${i}`;
                            const text = (key: 'name' | 'companyNumber' | 'nameCyrillic' | 'nameLatin', label: Parameters<typeof t>[0], max: number) => (
                                <TextField id={`${at}-${key}`} label={t(label)} value={p[key]} max={max} error={errorOf(`parents.${i}.${key}`)} onChange={(v) => change(p.key, { [key]: v })} />
                            );
                            return (
                                <ShadedRow as="li" key={p.key} className="space-y-default">
                                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                                        <ChoiceField
                                            id={`${at}-place`}
                                            label={t('group.place')}
                                            options={[
                                                { value: 'BG', label: t('group.inBulgaria') },
                                                { value: 'ABROAD', label: t('group.abroad') },
                                            ]}
                                            value={p.place}
                                            onChange={(v) => change(p.key, { place: v === 'ABROAD' ? 'ABROAD' : 'BG' })}
                                        />
                                        {p.place === 'BG' ? (
                                            <>
                                                {text('companyNumber', 'field.parentsCompanyNumber', 13)}
                                                {text('name', 'field.parentsName', 70)}
                                            </>
                                        ) : (
                                            <>
                                                <ChoiceField
                                                    id={`${at}-country`}
                                                    label={t('field.parentsCountry')}
                                                    options={countries}
                                                    value={p.country}
                                                    error={errorOf(`parents.${i}.country`)}
                                                    onChange={(country) => change(p.key, { country })}
                                                    search
                                                />
                                                {text('nameCyrillic', 'field.parentsNameCyrillic', 70)}
                                                {text('nameLatin', 'field.parentsNameLatin', 70)}
                                            </>
                                        )}
                                    </div>
                                    {parents.length > 1 && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() => onParents(parents.filter((o) => o.key !== p.key))}
                                            aria-label={t('group.removeNamed', { number: i + 1 })}
                                            id={`${at}-remove`}
                                        >
                                            {t('group.remove')}
                                        </Button>
                                    )}
                                </ShadedRow>
                            );
                        })}
                    </ul>
                    {parents.length < SAFT_PARENTS_MAX && (
                        <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => onParents(add(parents))} id={`${id}-parent-add`}>
                            {t('group.parent')}
                        </Button>
                    )}
                </div>
            )}
        </FieldGroup>
    );
}
