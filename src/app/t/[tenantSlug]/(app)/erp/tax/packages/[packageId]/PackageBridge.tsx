'use client';

/**
 * Why the return and the ledger's VAT accounts differ (Inflect Business
 * P17), group by group. A group whose two sides differ is signed by a person
 * with a reason before the return moves on; a group that agrees needs none.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { taxMoney, type TaxPackageWire } from '@/lib/erp/tax-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useDocumentNames } from './use-document-names';

/** Items listed under a group; a longer group says how many more there are. */
const SHOWN = 100;

export function PackageBridge({
    made,
    unsigned,
    maySign,
    onSign,
}: {
    made: TaxPackageWire;
    unsigned: readonly string[];
    maySign: boolean;
    onSign: (groupCode: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const nameOf = useDocumentNames(made);
    const money = (minor: number) => taxMoney(minor, made.currency, locale);
    const { bridge } = made;
    const sides = (ledger: number, ret: number, difference: number) => (
        <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-3">
            {(
                [
                    ['ledger', ledger],
                    ['return', ret],
                    ['difference', difference],
                ] as const
            ).map(([side, minor]) => (
                <div key={side} className="flex justify-between gap-compact md:block">
                    <dt className="text-content-muted">{t(`erp.taxPackage.bridge.${side}`)}</dt>
                    <dd className="tabular-nums text-content-emphasis">{money(minor)}</dd>
                </div>
            ))}
        </dl>
    );

    return (
        <div className="space-y-section" id="erp-tax-package-bridge">
            <Card className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={2}>{t('erp.taxPackage.bridge.title')}</Heading>
                    <p className="text-sm text-content-muted">{t('erp.taxPackage.bridge.description')}</p>
                </div>
                {sides(bridge.ledgerMinor, bridge.returnMinor, bridge.differenceMinor)}
            </Card>
            {bridge.groups.length === 0 && <InlineEmptyState title={t('erp.taxPackage.bridge.nothing')} />}
            {bridge.groups.map((group) => {
                const signed = made.signoffs.find((s) => s.groupCode === group.code);
                const waits = unsigned.includes(group.code);
                return (
                    <Card key={group.code} className="space-y-default" id={`erp-tax-bridge-${group.code}`}>
                        <div className="flex flex-wrap items-start justify-between gap-compact">
                            <div className="space-y-tight">
                                <Heading level={3}>{t(`erp.taxPackage.group.${group.code}`)}</Heading>
                                <p className="text-sm text-content-muted">{t(`erp.taxPackage.groupHint.${group.code}`)}</p>
                            </div>
                            {waits ? (
                                maySign ? (
                                    <Button variant="secondary" onClick={() => onSign(group.code)} id={`erp-tax-sign-${group.code}`}>
                                        {t('erp.taxPackage.sign.action')}
                                    </Button>
                                ) : (
                                    <StatusBadge variant="warning">{t('erp.taxPackage.sign.waiting')}</StatusBadge>
                                )
                            ) : (
                                signed && <StatusBadge variant="success">{t('erp.taxPackage.sign.signed')}</StatusBadge>
                            )}
                        </div>
                        {sides(group.ledgerMinor, group.returnMinor, group.differenceMinor)}
                        {signed && (
                            <p className="text-sm text-content-default">
                                {t(`erp.taxPackage.signoff.${signed.signoffCode}`)}
                                {signed.signoffNote && <span className="break-words">: {signed.signoffNote}</span>}{' '}
                                <span className="text-content-muted">{formatDate(signed.createdAt)}</span>
                            </p>
                        )}
                        <Accordion type="single" collapsible>
                            <AccordionItem value="items">
                                <AccordionTrigger>{t('erp.taxPackage.bridge.items', { count: group.items.length })}</AccordionTrigger>
                                <AccordionContent>
                                    <ul className="divide-y divide-border-subtle text-sm">
                                        {group.items.slice(0, SHOWN).map((item, i) => (
                                            <li key={i} className="flex flex-wrap items-baseline justify-between gap-compact py-2">
                                                <span className="min-w-0 break-words text-content-default">
                                                    {item.entryId && (nameOf(item.entryId) ?? t('erp.taxPackage.aDocument'))}
                                                    {item.entryId && item.journalId && ' · '}
                                                    {item.journalId && (
                                                        <Link
                                                            href={`/t/${tenantSlug}/erp/journals/${item.journalId}`}
                                                            prefetch={false}
                                                            className="text-content-emphasis underline"
                                                        >
                                                            {item.journalNumber === null
                                                                ? t('erp.taxPackage.bridge.aJournal')
                                                                : t('erp.journal.title', { number: item.journalNumber })}
                                                        </Link>
                                                    )}
                                                </span>
                                                <span className="tabular-nums text-content-muted">
                                                    {t('erp.taxPackage.bridge.pair', { ledger: money(item.ledgerMinor), return: money(item.returnMinor) })}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                    {group.items.length > SHOWN && (
                                        <p className="text-sm text-content-muted">{t('erp.taxPackage.bridge.more', { count: group.items.length - SHOWN })}</p>
                                    )}
                                </AccordionContent>
                            </AccordionItem>
                        </Accordion>
                    </Card>
                );
            })}
        </div>
    );
}
