'use client';

/**
 * The return's boxes as the form prints them (Inflect Business P17), zeros
 * included. A box that sums documents opens them; the others are worked out
 * from it. A VIES statement shows the two boxes it has to agree with.
 */
import { useLocale, useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { TAX_BOX_SECTIONS, TAX_SUMMED_BOXES, TAX_VIES_BOXES, taxBoxText, type TaxPackageWire } from '@/lib/erp/tax-ui';

export function PackageBoxes({ made, onOpen }: { made: TaxPackageWire; onOpen: (box: string) => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const vat = made.taxService === 'VAT_RETURN';
    const sections: ReadonlyArray<{ section: string; boxes: readonly string[] }> = vat ? TAX_BOX_SECTIONS : [{ section: 'vies', boxes: TAX_VIES_BOXES }];
    return (
        <div className="space-y-section" id="erp-tax-package-boxes">
            <p className="text-sm text-content-muted">{t('erp.taxPackage.boxesHint')}</p>
            {sections.map(({ section, boxes }) => (
                <Card key={section} className="space-y-default">
                    <Heading level={2}>{t(`erp.taxPackage.section.${section}`)}</Heading>
                    <ul className="divide-y divide-border-subtle text-sm">
                        {boxes.map((box) => {
                            const amount = taxBoxText(made, box, locale);
                            const name = t(`erp.taxPackage.box.${box}`);
                            const zero = box === '33' ? false : !made.boxes[box as keyof typeof made.boxes];
                            return (
                                <li key={box} className="flex items-baseline justify-between gap-default py-2">
                                    <span className={cn('min-w-0 break-words', zero ? 'text-content-muted' : 'text-content-default')}>
                                        <span className="font-mono tabular-nums text-content-muted">{box}</span> {name}
                                    </span>
                                    {TAX_SUMMED_BOXES.has(box) && !zero ? (
                                        <button
                                            type="button"
                                            onClick={() => onOpen(box)}
                                            className="shrink-0 tabular-nums text-content-emphasis underline"
                                            aria-label={t('erp.taxPackage.openBox', { box, amount })}
                                            id={`erp-tax-box-${box}`}
                                        >
                                            {amount}
                                        </button>
                                    ) : (
                                        <span className={cn('shrink-0 tabular-nums', zero ? 'text-content-muted' : 'text-content-emphasis')}>{amount}</span>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </Card>
            ))}
        </div>
    );
}
