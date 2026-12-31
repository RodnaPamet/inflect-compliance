'use client';

/**
 * The people a file names (Islestone module A39b; Islestone's `ImportView.tsx`,
 * sub-phase 5.5a, same licensor; its owner decision 728): each a member or
 * nobody. An exact address match is suggested, and is no match until a person
 * saves it.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { refusalText } from '@/components/pm/settings/settings-data';
import { usePersonOptions } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { useToast } from '@/components/ui/hooks';
import type { ImportPersonDto, WorkImportDto } from '@/lib/pm/import/types';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { importKey } from './ImportCounts';
import { useImportPeople, useImportWrites } from './use-imports';

const NOBODY = '__nobody__';

export function ImportPeople({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const { data } = useImportPeople(imp.id);
    const { savePeople } = useImportWrites(imp.id);
    const [choices, setChoices] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const list = data?.people ?? [];
    // Also once the choice is over: a finished import still names whom each person became.
    // While somebody is still chosen, of a private project's people alone (8.4d); afterwards the list only gives names.
    const target = imp.viewer.setPeople && imp.mapping?.target.kind === 'existing' ? imp.mapping.target.projectId : null;
    // Whoever was matched already stays named when they may not be chosen any more (8.1d).
    const { options: people } = usePersonOptions(target, list.map((p) => p.matchedUserId), imp.viewer.setPeople || list.some((p) => p.matchedUserId !== null));
    if (list.length === 0) return null;

    const options: ComboboxOption[] = [{ value: NOBODY, label: t('nobody') }, ...people];
    const chosen = (p: ImportPersonDto) => choices[p.sourceUserId] ?? (p.decided ? p.matchedUserId : p.suggestedUserId) ?? NOBODY;
    const standing = (p: ImportPersonDto) => (p.decided ? t(`basis.${p.basis}`) : p.suggestedUserId ? t('suggested') : t('undecided'));

    const save = async () => {
        setBusy(true);
        try {
            await savePeople(list.map((p) => ({ sourceUserId: p.sourceUserId, userId: chosen(p) === NOBODY ? null : chosen(p) })), imp.version);
            setChoices({});
            toast.success(t(importKey(imp.sourceKind, 'peopleSaved')));
        } catch (err) {
            toast.error(refusalText(err, t('peopleFailed')));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card as="section" aria-labelledby="pm-import-people" className="space-y-default">
            <Heading level={2} id="pm-import-people">
                {t('peopleHeading')}
            </Heading>
            <p className="text-sm text-content-muted">{t(importKey(imp.sourceKind, 'peopleHint'))}</p>
            <ul className="space-y-tight">
                {list.map((p, i) => (
                    <li key={p.sourceUserId} className="grid grid-cols-1 items-center gap-tight md:grid-cols-3" data-testid="pm-import-person">
                        <span className="text-sm">{p.name}</span>
                        <span className="text-xs text-content-muted">{standing(p)}</span>
                        <Combobox
                            id={`pm-import-person-${i}`}
                            disabled={!imp.viewer.setPeople || busy}
                            selected={options.find((o) => o.value === chosen(p)) ?? null}
                            setSelected={(o) => o && setChoices((c) => ({ ...c, [p.sourceUserId]: o.value }))}
                            options={options}
                            caret
                            buttonProps={{ 'aria-label': t('personFor', { name: p.name }) }}
                        />
                    </li>
                ))}
            </ul>
            {imp.viewer.setPeople && <Button id="pm-import-save-people" variant="secondary" text={t('savePeople')} disabled={busy} loading={busy} onClick={() => void save()} />}
        </Card>
    );
}
