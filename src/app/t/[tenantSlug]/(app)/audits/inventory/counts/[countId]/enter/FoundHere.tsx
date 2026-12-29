'use client';

/**
 * Something that stands in the store and is on no card (Infleqt Audit 7b). Whether the
 * client's list has it is not said: whoever counts works blind. It is saved at once and
 * is not kept on the phone, because it has names and codes in it.
 */
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import type { LineAnswer } from '@/app-layer/usecases/audit-inventory-counting';
import { apiPost } from '@/lib/api-client';
import { readQuantity } from '@/lib/audit-inventory/count';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { refusedBecause } from '../../../../datasets/_components/dataset-ui';
import { ANSWER_MS, countPath, todayHere, useCountWords } from '../../_components/count-ui';
import { QuantityField } from './EntryForm';

export function FoundHere({ countId, byPlace, places, place: startPlace, code: startCode, countedOn, fromPaper, onAdded, onThere, onClose }: { countId: string; byPlace: boolean; places: readonly string[]; /** Proposed: `''` is what has no place, null is not known. */ place: string | null; code: string; countedOn: string; fromPaper: boolean; onAdded: (answer: LineAnswer) => void; /** It is a line already. */ onThere: (code: string) => void; onClose: () => void }) {
    const words = useCountWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const [item, setItem] = useState({ code: startCode, name: '', unit: '', place: startPlace ?? '', noPlace: startPlace === '', typed: '' });
    const [missing, setMissing] = useState<{ item: boolean; place: boolean; typed: string | null }>({ item: false, place: false, typed: null });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<{ text: string; isThere: boolean } | null>(null);
    const sent = useRef<{ body: string; key: string; at: string } | null>(null);
    const set = (part: Partial<typeof item>) => setItem((now) => ({ ...now, ...part }));
    const unsaved = item.typed !== '' || item.name !== '';
    useUnsavedChangesWarning(unsaved);
    useUnsavedNavigationGuard(unsaved, t('enter.leaveConfirm'));

    async function save() {
        const read = readQuantity(item.typed);
        const none = item.code.trim() === '' && item.name.trim() === '';
        const nowhere = byPlace && !item.noPlace && item.place.trim() === '';
        setMissing({ item: none, place: nowhere, typed: read.ok ? null : t(`quantity.${read.reason}`) });
        if (none || nowhere || !read.ok) return;
        if (countedOn > todayHere()) {
            setError({ text: `${t('refused.COUNT_DAY_IN_FUTURE')} ${t('enter.dayFirst')}`, isThere: false });
            return;
        }
        const asked = { basis: 'FLOOR', code: item.code.trim() || null, name: item.name.trim() || null, unit: item.unit.trim() || null, place: byPlace && !item.noPlace ? item.place : '' };
        const body = JSON.stringify([asked, item.typed.trim(), countedOn, fromPaper]);
        if (sent.current?.body !== body) sent.current = { body, key: crypto.randomUUID(), at: new Date().toISOString() };
        setSaving(true);
        setError(null);
        try {
            const counted = { typed: item.typed.trim(), countedOn, countedAt: fromPaper ? null : sent.current.at, fromPaper };
            onAdded(await apiPost<LineAnswer>(apiUrl(`${countPath(countId)}/lines`), { ...asked, counted, commandKey: sent.current.key }, undefined, { signal: AbortSignal.timeout(ANSWER_MS) }));
        } catch (err) {
            const because = refusedBecause(err);
            setError({ text: because ? words.refusal(err) : t('found.notSaved'), isThere: because?.reason === 'COUNT_LINE_ALREADY_THERE' });
            setSaving(false);
        }
    }
    return (
        <form
            className="space-y-default rounded-lg border border-border-subtle p-default"
            id="count-found"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <div>
                <Heading level={3}>{t('found.title')}</Heading>
                <p className="text-sm text-content-muted">{t('found.hint')}</p>
            </div>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <FormField label={words.field('itemCode')} error={missing.item ? t('refused.ITEM_NEEDED') : undefined}>
                    <Input id="count-found-code" value={item.code} maxLength={100} autoComplete="off" autoCapitalize="off" autoFocus onChange={(e) => set({ code: e.target.value })} />
                </FormField>
                <FormField label={words.field('itemName')}>
                    <Input id="count-found-name" value={item.name} maxLength={300} autoComplete="off" onChange={(e) => set({ name: e.target.value })} />
                </FormField>
                {byPlace && (
                    <div className="space-y-tight">
                        <FormField label={words.field('warehouse')} description={t('found.placeHint')} error={missing.place ? t('found.placeNeeded') : undefined} required={!item.noPlace}>
                            <Input id="count-found-place" value={item.noPlace ? '' : item.place} disabled={item.noPlace} maxLength={100} autoComplete="off" list="count-found-places" onChange={(e) => set({ place: e.target.value })} />
                        </FormField>
                        <label className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                            <Checkbox id="count-found-no-place" checked={item.noPlace} onCheckedChange={(on) => set({ noPlace: on === true })} />
                            {t('found.noPlace')}
                        </label>
                    </div>
                )}
                <FormField label={words.field('unit')} description={t('found.unitHint')}>
                    <Input id="count-found-unit" value={item.unit} maxLength={100} autoComplete="off" onChange={(e) => set({ unit: e.target.value })} />
                </FormField>
            </div>
            <datalist id="count-found-places">
                {places.filter(Boolean).map((place) => (
                    <option key={place} value={place} />
                ))}
            </datalist>
            <QuantityField id="count-found-quantity" large required label={t('enter.quantity')} value={item.typed} onChange={(typed) => set({ typed })} error={missing.typed ?? undefined} />
            {error && (
                <InlineNotice variant="error" id="count-found-error">
                    <p>{error.text}</p>
                    {error.isThere && (
                        <Button variant="secondary" size="sm" className="mt-tight" onClick={() => onThere(item.code.trim())}>
                            {t('found.show')}
                        </Button>
                    )}
                </InlineNotice>
            )}
            <div className="flex flex-wrap gap-tight">
                <Button type="submit" variant="secondary" loading={saving} disabled={saving} id="count-found-save">
                    {t('enter.save')}
                </Button>
                <Button variant="ghost" onClick={onClose}>
                    {t('enter.cancel')}
                </Button>
            </div>
        </form>
    );
}
