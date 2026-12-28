'use client';

/** The lines of a count beside the book (Infleqt Audit 7b). For the desk: whoever counts reads the other page. */
import { useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { DataTable, createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { CountLineView, CountView, ListPlacesView } from '@/app-layer/usecases/audit-inventory-counts';
import type { LineAnswer } from '@/app-layer/usecases/audit-inventory-counting';
import { apiPost } from '@/lib/api-client';
import type { LineState } from '@/lib/audit-inventory/count';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { wholeChoice } from '../../../datasets/_components/dataset-ui';
import { countPath, placesPath, useCountWords } from '../_components/count-ui';

const SHOWN_AT_ONCE = 100;
const VARIANT: Record<LineState, StatusBadgeVariant> = { TO_COUNT: 'neutral', COUNTED: 'success', NOT_COUNTED: 'warning', WITHDRAWN: 'neutral' };

/** An item of the list that the draw left out or passed by. */
function PickFromList({ count, onAdded, onClose }: { count: CountView; onAdded: () => void; onClose: () => void }) {
    const words = useCountWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const byPlace = count.draw?.byPlace === true;
    const places = useTenantSWR<ListPlacesView>(byPlace && count.list && !count.list.deleted ? placesPath(count.list.datasetId) : null, { revalidateOnFocus: false });
    const [code, setCode] = useState('');
    const [place, setPlace] = useState('');
    const [empty, setEmpty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);
    const options = places.data?.places.map((one) => ({ value: `=${one.place}`, label: words.place(one.place) }));
    const chosen = options?.find(({ value }) => value === `=${place}`) ?? null;

    async function add() {
        setEmpty(code.trim() === '');
        if (code.trim() === '') return;
        const asked = { basis: 'PICKED', code: code.trim(), place: byPlace ? place : '' };
        const body = JSON.stringify(asked);
        if (sent.current?.body !== body) sent.current = { body, key: crypto.randomUUID() };
        setSaving(true);
        setError(null);
        try {
            await apiPost<LineAnswer>(apiUrl(`${countPath(count.id)}/lines`), { ...asked, commandKey: sent.current.key });
            onAdded();
        } catch (err) {
            setError(words.refusal(err));
            setSaving(false);
        }
    }
    return (
        <form
            className="space-y-default rounded-lg border border-border-subtle p-default"
            id="count-pick"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void add();
            }}
        >
            <div>
                <Heading level={3}>{t('pick.title')}</Heading>
                <p className="text-sm text-content-muted">{t('pick.hint')}</p>
            </div>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <FormField label={words.field('itemCode')} required error={empty ? t('pick.need') : undefined}>
                    <Input id="count-pick-code" value={code} maxLength={100} autoComplete="off" autoFocus onChange={(e) => setCode(e.target.value)} />
                </FormField>
                {byPlace && (
                    <FormField label={words.field('warehouse')}>
                        <Combobox id="count-pick-place" options={options} selected={chosen} setSelected={(option) => option && setPlace(option.value.slice(1))} placeholder={words.place('')} matchTriggerWidth forceDropdown {...wholeChoice(words.field('warehouse'), chosen?.label)} caret />
                    </FormField>
                )}
            </div>
            {error && (
                <InlineNotice variant="error" id="count-pick-error">
                    {error}
                </InlineNotice>
            )}
            <div className="flex flex-wrap gap-tight">
                <Button type="submit" variant="secondary" size="sm" loading={saving} disabled={saving} id="count-pick-save">
                    {t('pick.save')}
                </Button>
                <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
                    {t('enter.cancel')}
                </Button>
            </div>
        </form>
    );
}

export function LinesPanel({ count, onChanged }: { count: CountView; onChanged: () => void }) {
    const words = useCountWords();
    const { t, tInventory, decimal, money, number } = words;
    const [show, setShow] = useState<'ALL' | 'TO_COUNT'>('ALL');
    const [shown, setShown] = useState(SHOWN_AT_ONCE);
    const showMore = () => setShown((now) => now + SHOWN_AT_ONCE);
    const [picking, setPicking] = useState(false);
    const currency = count.list?.currency ?? null;
    const hasBook = count.list !== null;
    const lines = count.lines.filter(({ state }) => show === 'ALL' || state === 'TO_COUNT');

    const columns = useMemo(
        () =>
            createColumns<CountLineView>([
                {
                    id: 'name',
                    header: words.field('itemName'),
                    accessorFn: (l) => l.name ?? l.code ?? '',
                    cell: ({ row: { original: l } }) => (
                        <span className="block min-w-0 wrap-anywhere">
                            <span className="text-content-emphasis">{l.name ?? l.code}</span>
                            {l.name && l.code && <span className="block text-xs text-content-muted">{l.code}</span>}
                        </span>
                    ),
                },
                { id: 'place', header: words.field('warehouse'), accessorFn: (l) => l.place, cell: ({ row: { original: l } }) => <span className="wrap-anywhere">{words.place(l.place)}</span> },
                ...(hasBook
                    ? ([
                          { id: 'quantity', header: t('lines.bookQuantity'), accessorFn: (l: CountLineView) => l.bookQuantity ?? '', cell: ({ row: { original: l } }: { row: { original: CountLineView } }) => <span className="tabular-nums">{l.bookQuantity === null ? '—' : `${decimal(l.bookQuantity)}${l.unit ? ` ${l.unit}` : ''}`}</span> },
                          { id: 'value', header: t('lines.bookValue'), accessorFn: (l: CountLineView) => l.bookValue ?? '', cell: ({ row: { original: l } }: { row: { original: CountLineView } }) => <span className="tabular-nums">{l.bookValue === null ? '—' : money(l.bookValue, currency)}</span> },
                      ] as const)
                    : []),
                {
                    id: 'basis',
                    header: t('lines.basis'),
                    accessorFn: (l) => l.basis,
                    cell: ({ row: { original: l } }) => (
                        <span className="text-content-muted">
                            {t(`basis.${l.basis}`)}
                            {l.basis === 'FLOOR' && l.inList !== 'NO_LIST' && <span className="block text-xs">{t(`inList.${l.inList}`)}</span>}
                        </span>
                    ),
                },
                {
                    id: 'state',
                    header: t('list.state'),
                    accessorFn: (l) => l.state,
                    cell: ({ row: { original: l } }) => (
                        <StatusBadge size="sm" variant={VARIANT[l.state]}>
                            {t(`lineState.${l.state}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [words, t, decimal, money, currency, hasBook],
    );
    return (
        <div className="space-y-default">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('enter.show')}
                    options={[
                        { value: 'ALL', label: t('enter.all') },
                        { value: 'TO_COUNT', label: t('enter.toCount', { count: number(count.progress.toCount) }) },
                    ]}
                    selected={show}
                    selectAction={(next) => {
                        setShow(next === 'TO_COUNT' ? 'TO_COUNT' : 'ALL');
                        setShown(SHOWN_AT_ONCE);
                    }}
                />
                {count.can.count && count.list && !picking && (
                    <Button variant="secondary" size="sm" icon={<Plus className="size-4" aria-hidden="true" />} onClick={() => setPicking(true)} id="count-pick-open">
                        {t('pick.add')}
                    </Button>
                )}
            </div>
            {picking && (
                <PickFromList
                    count={count}
                    onAdded={() => {
                        setPicking(false);
                        onChanged();
                    }}
                    onClose={() => setPicking(false)}
                />
            )}
            <DataTable
                data-testid="count-lines-table"
                data={lines.slice(0, shown)}
                columns={columns}
                getRowId={(line) => line.id}
                selectionEnabled={false}
                resourceName={(plural) => tInventory(plural ? 'resourcePlural' : 'resourceSingular')}
                emptyState={<p className="p-default text-center text-sm text-content-muted">{t(count.progress.all === 0 ? 'lines.none' : 'enter.allDone')}</p>}
            />
            {lines.length > shown && (
                <Button variant="secondary" size="sm" onClick={showMore}>
                    {t('enter.showMore', { count: number(lines.length - shown) })}
                </Button>
            )}
        </div>
    );
}
