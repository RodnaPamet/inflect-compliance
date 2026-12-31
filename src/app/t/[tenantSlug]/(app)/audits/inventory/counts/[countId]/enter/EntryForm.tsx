'use client';

/**
 * What is typed into one line (Infleqt Audit 7b): one large number, and under "More"
 * whatever else there is to say of it. The number may be a small sum; what was
 * understood is shown, and nothing is rounded or guessed.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { COUNT_NOTE_MAX, SPOT_MAX, TYPED_MAX, hasQuantity, readQuantity, remarksOf, type CountMoment, type RemarkCode } from '@/lib/audit-inventory/count';
import { TYPED_KINDS, type DraftProblem, type EntryDraft, type FigureField } from '@/lib/audit-inventory/entry-draft';

import { useCountWords } from '../../_components/count-ui';

/** A number with `*` and `+`, which the keyboard of a phone does not have on its digits. */
export function QuantityField({ id, value, onChange, label, error, inputRef, large = false, required = false }: { id: string; value: string; onChange: (value: string) => void; label: string; error?: string; inputRef?: (field: HTMLInputElement | null) => void; large?: boolean; required?: boolean }) {
    const { t, decimal } = useCountWords();
    const field = useRef<HTMLInputElement | null>(null);
    const hold = useCallback(
        (input: HTMLInputElement | null) => {
            field.current = input;
            inputRef?.(input);
        },
        [inputRef],
    );
    const read = readQuantity(value);
    const understood = read.ok && (read.isSum || read.couldBeThousands) ? t('enter.understood', { quantity: decimal(read.value) }) : undefined;

    function insert(sign: string) {
        const input = field.current;
        const at = input?.selectionStart ?? value.length;
        onChange((value.slice(0, at) + sign + value.slice(input?.selectionEnd ?? at)).slice(0, TYPED_MAX));
        // After React has written the new text, or the caret would go to its end.
        requestAnimationFrame(() => input?.setSelectionRange(at + 1, at + 1));
    }
    return (
        <div className="space-y-tight">
            <FormField label={label} description={understood} error={error} required={required}>
                <Input
                    id={id}
                    ref={hold}
                    inputMode="decimal"
                    enterKeyHint="done"
                    autoComplete="off"
                    maxLength={TYPED_MAX}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    className={large ? 'h-14 scroll-mb-24 text-2xl tabular-nums' : 'scroll-mb-24 tabular-nums'}
                />
            </FormField>
            {large && (
                <div className="flex gap-tight">
                    {(['*', '+'] as const).map((sign) => (
                        // The field keeps the focus, or the keyboard would close at each press.
                        <Button key={sign} variant="secondary" className="h-11 w-16 text-xl" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(sign)} aria-label={t(sign === '*' ? 'enter.times' : 'enter.plus')}>
                            {sign}
                        </Button>
                    ))}
                </div>
            )}
        </div>
    );
}

const DETAILS = ['notClients', 'damaged', 'cameIn', 'wentOut'] as const satisfies readonly FigureField[];
/** The books of the end of a day hold what came in after the count, and those of its start do not hold what came in before it. */
export const detailKey = (field: (typeof DETAILS)[number], moment: CountMoment) => (field === 'cameIn' || field === 'wentOut' ? (`enter.detail.${field}.${moment}` as const) : (`enter.detail.${field}` as const));

export function EntryForm({ lineId, unit, moment, draft, onChange, onSave, onCancel, problem, inputRef, children }: { lineId: string; unit: string | null; moment: CountMoment; draft: EntryDraft; /** What else can be done with the line, under "More". */ children?: ReactNode; onChange: (draft: EntryDraft) => void; onSave: () => void; onCancel?: () => void; problem: DraftProblem | null; inputRef?: (field: HTMLInputElement | null) => void }) {
    const { t } = useCountWords();
    const correcting = draft.corrects !== null;
    const quantity = hasQuantity(draft.kind);
    const { codes } = remarksOf(draft.kind, correcting);
    const said = draft.kind !== 'COUNTED' || [...DETAILS.map((field) => draft[field]), draft.note, draft.spot].some((text) => text !== '');
    const [more, setMore] = useState(false);
    const isOpen = more || said;
    const set = (part: Partial<EntryDraft>) => onChange({ ...draft, ...part });
    const wrong = (field: DraftProblem['field']) => {
        if (problem?.field !== field) return undefined;
        return problem.why === 'PARTS_OVER_QUANTITY' || problem.why === 'REMARK_NEEDED' || problem.why === 'NOTE_NEEDED' ? t(`refused.${problem.why}`) : t(`quantity.${problem.why}`);
    };
    const id = (name: string) => `count-${name}-${lineId}`;
    return (
        <form
            className="space-y-default"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                onSave();
            }}
        >
            {quantity && <QuantityField id={id('quantity')} large label={unit ? t('enter.quantityIn', { unit }) : t('enter.quantity')} value={draft.typed} onChange={(typed) => set({ typed })} error={wrong('typed')} inputRef={inputRef} />}
            {codes.length > 0 && (
                <FormField label={t(correcting ? 'enter.whyCorrected' : 'enter.why')} error={wrong('remarkCode')} required>
                    <RadioGroup id={id('remark')} aria-label={t(correcting ? 'enter.whyCorrected' : 'enter.why')} value={draft.remarkCode ?? ''} onValueChange={(code) => set({ remarkCode: code as RemarkCode })} className="gap-0">
                        {codes.map((code) => (
                            <label key={code} htmlFor={`${id('remark')}-${code}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                                <RadioGroupItem value={code} id={`${id('remark')}-${code}`} />
                                {t(`remark.${code}`)}
                            </label>
                        ))}
                    </RadioGroup>
                </FormField>
            )}
            {isOpen && (
                <div className="space-y-default" id={id('more')}>
                    <FormField label={t('enter.how')}>
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('enter.how')}
                            options={TYPED_KINDS.map((kind) => ({ value: kind, label: t(`enter.kind.${kind}`) }))}
                            selected={draft.kind}
                            selectAction={(kind) => {
                                setMore(true);
                                set({ kind: TYPED_KINDS.find((one) => one === kind) ?? 'COUNTED', remarkCode: null });
                            }}
                        />
                    </FormField>
                    {quantity && (
                        <>
                            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                                {DETAILS.map((field) => (
                                    <QuantityField key={field} id={id(field)} label={t(detailKey(field, moment))} value={draft[field]} onChange={(text) => set({ [field]: text })} error={wrong(field)} />
                                ))}
                            </div>
                            <FormField label={t('enter.spot')} description={t('enter.spotHint')}>
                                <Input id={id('spot')} value={draft.spot} maxLength={SPOT_MAX} autoComplete="off" onChange={(e) => set({ spot: e.target.value })} />
                            </FormField>
                        </>
                    )}
                    <FormField label={t('enter.note')} error={wrong('note')} required={draft.remarkCode === 'OTHER'}>
                        <Textarea id={id('note')} rows={2} value={draft.note} maxLength={COUNT_NOTE_MAX} onChange={(e) => set({ note: e.target.value })} />
                    </FormField>
                    {children}
                </div>
            )}
            {!isOpen && draft.remarkCode === 'OTHER' && (
                <FormField label={t('enter.note')} error={wrong('note')} required>
                    <Textarea id={id('note')} rows={2} value={draft.note} maxLength={COUNT_NOTE_MAX} onChange={(e) => set({ note: e.target.value })} />
                </FormField>
            )}
            <div className="flex flex-wrap gap-tight">
                {/* The one primary look of the page: the line that is being typed. */}
                <Button type="submit" variant={draft.typed.trim() !== '' || draft.remarkCode !== null ? 'primary' : 'secondary'} id={id('save')}>
                    {t('enter.save')}
                </Button>
                {!isOpen && (
                    <Button variant="ghost" onClick={() => setMore(true)} id={id('open-more')}>
                        {t('enter.more')}
                    </Button>
                )}
                {onCancel && (
                    <Button variant="ghost" onClick={onCancel}>
                        {t('enter.cancel')}
                    </Button>
                )}
            </div>
        </form>
    );
}
