'use client';

/**
 * Prepare a month's declaration from its approved pay runs, or the next one
 * after an answer (Inflect Business P24). Preparing compares every figure with
 * payroll; it approves nothing and sends nothing. The two things only a person
 * knows, what later pay was and the authority's permission, stay folded away
 * until somebody opens them or the last try asked for them.
 */
import { useState } from 'react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { DECLARATION_KINDS, INCREASE_BASES, type DeclarationKind, type IncreaseBasis } from '@/lib/erp/declarations/contract';
import { DECLARATIONS_PATH, idIn } from '@/lib/erp/declarations/declarations-ui';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { ChoiceField } from '../../tax/fields';
import { HrDialog } from '../HrDialog';
import { monthInText, recentMonths } from '../payroll/payroll-ui';
import { useCommandId, useHrT } from '../use-hr-ui';
import { useDeclarationSend } from './use-declarations';

export interface PrepareAgain {
    readonly kind: DeclarationKind;
    readonly month: string;
    /** What stopped the last one, so the questions are open from the start. */
    readonly asked: { readonly basis: boolean; readonly permission: boolean };
}

export function PrepareDeclarationModal({
    bookId, today, again, initialKind, initialMonth, onClose, onReread, onPrepared,
}: {
    bookId: string;
    today: string;
    /** The month declared again; absent for a new declaration. */
    again?: PrepareAgain;
    initialKind?: DeclarationKind | null;
    initialMonth?: string | null;
    onClose: () => void;
    onReread: () => void;
    onPrepared: (declarationId: string) => void;
}) {
    const t = useHrT();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const months = recentMonths(today.slice(0, 7));
    const [kind, setKind] = useState<DeclarationKind>(again?.kind ?? initialKind ?? 'CONTRIBUTIONS');
    // Payroll is declared in the month after it, so that is the month offered.
    const [month, setMonth] = useState(again?.month ?? initialMonth ?? months[1]);
    const [basis, setBasis] = useState<IncreaseBasis | ''>('');
    const [permission, setPermission] = useState('');
    const [open, setOpen] = useState<string>(again?.asked.basis || again?.asked.permission ? 'more' : '');
    const offered = months.includes(month) ? months : [month, ...months];

    return (
        <HrDialog
            id="erp-declaration-prepare"
            title={again ? t('erp.declarations.prepare.againTitle', { month: monthInText(again.month) }) : t('erp.declarations.prepare.title')}
            description={t(again ? 'erp.declarations.prepare.againDesc' : 'erp.declarations.prepare.desc')}
            submitLabel={t('erp.declarations.prepare.submit')}
            version={null}
            send={() => {
                if (again?.asked.basis && !basis) return t('erp.declarations.prepare.basisMissing');
                if (again?.asked.permission && !permission.trim()) return t('erp.declarations.prepare.permissionMissing');
                const draft = {
                    bookId, declarationKind: kind, periodLabel: month,
                    ...(kind === 'CONTRIBUTIONS' && basis ? { increaseBasis: basis } : {}), ...(permission.trim() ? { permissionReference: permission.trim() } : {}),
                };
                return send(DECLARATIONS_PATH, { ...draft, commandId: commandIdFor(draft) });
            }}
            onDone={(body) => onPrepared((body as { id: string }).id)}
            onReread={onReread}
            onClose={onClose}
            refusalExtra={(details) => {
                const existing = idIn(details, 'declarationId');
                return existing ? (
                    <Button variant="secondary" size="sm" onClick={() => onPrepared(existing)} id="erp-declaration-prepare-existing">
                        {t('erp.declarations.prepare.openExisting')}
                    </Button>
                ) : null;
            }}
        >
            {!again && (
                <>
                    <ChoiceField
                        id="erp-declaration-prepare-kind"
                        label={t('erp.declarations.col.kind')}
                        options={DECLARATION_KINDS.map((k) => ({ value: k, label: t(`erp.declarations.kindLong.${k}`) }))}
                        value={kind}
                        onChange={(next) => setKind(next as DeclarationKind)}
                    />
                    <ChoiceField
                        id="erp-declaration-prepare-month"
                        label={t('erp.declarations.col.month')}
                        description={t(`erp.declarations.prepare.monthHint.${kind}`)}
                        options={offered.map((m) => ({ value: m, label: formatMonthYear(`${m}-01`) }))}
                        value={month}
                        onChange={setMonth}
                    />
                </>
            )}
            <Accordion type="single" collapsible value={open} onValueChange={setOpen}>
                <AccordionItem value="more">
                    <AccordionTrigger id="erp-declaration-prepare-more">{t('erp.declarations.prepare.more')}</AccordionTrigger>
                    <AccordionContent>
                        <div className="space-y-default">
                            {kind === 'CONTRIBUTIONS' && (
                                <FormField label={t('erp.declarations.prepare.basis')} description={t('erp.declarations.prepare.basisHint')} required={again?.asked.basis}>
                                    <RadioGroup value={basis} onValueChange={(next) => setBasis(next as IncreaseBasis)} className="space-y-tight">
                                        {INCREASE_BASES.map((b) => (
                                            <span key={b} className="flex items-start gap-tight">
                                                <RadioGroupItem value={b} id={`erp-declaration-basis-${b}`} />
                                                <Label htmlFor={`erp-declaration-basis-${b}`} className="leading-normal">
                                                    {t(`erp.declarations.prepare.basisOption.${b}`)}
                                                </Label>
                                            </span>
                                        ))}
                                    </RadioGroup>
                                </FormField>
                            )}
                            <FormField label={t('erp.declarations.prepare.permission')} description={t('erp.declarations.prepare.permissionHint')} required={again?.asked.permission}>
                                <Input id="erp-declaration-prepare-permission" value={permission} maxLength={100} autoComplete="off" onChange={(e) => setPermission(e.target.value)} />
                            </FormField>
                        </div>
                    </AccordionContent>
                </AccordionItem>
            </Accordion>
        </HrDialog>
    );
}
