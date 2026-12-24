'use client';

/**
 * What stands behind one line of a statement (Inflect Business P18.3): for a
 * total the lines it adds up, for any other line the accounts in it, and for
 * an account its entries in the year. The accounts and their figures are the
 * ones frozen with the statements.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { Heading } from '@/components/ui/typography';
import { priorOf, statementExact, statementLabel, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { Fact } from '../fields';
import { LineEntries } from './LineEntries';
import { linesOf, statementOf } from './set-ui';

export function LineSheet({ set, line, onLine, onClose }: { set: StatementSetWire; line: string; onLine: (line: string) => void; onClose: () => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const [accountId, setAccountId] = useState<string | null>(null);
    const found = linesOf(set).get(line);
    if (!found) return null;
    const children = statementOf(set, line).filter((l) => l.parent === line);
    const prior = priorOf(set.comparatives, line);
    const title = statementLabel(found.label, locale);
    const money = (minor: string | number) => <span className="tabular-nums">{statementExact(minor, locale)}</span>;
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('line.description', { currency: set.currency })} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-statement-line-sheet">
                    <dl className="grid grid-cols-2 gap-default">
                        <Fact label={String(set.fiscalYear)} value={money(found.minor)} />
                        <Fact label={String(set.fiscalYear - 1)} value={prior ? money(prior.minor) : t('line.priorMissing')} />
                        {found.inMinor != null && <Fact label={t('set.colIn')} value={money(found.inMinor)} />}
                        {found.outMinor != null && <Fact label={t('set.colOut')} value={money(found.outMinor)} />}
                    </dl>
                    {children.length > 0 && (
                        <section className="space-y-compact">
                            <Heading level={3}>{t('line.madeOf')}</Heading>
                            <ul className="space-y-tight text-sm">
                                {children.map((c) => (
                                    <li key={c.line} className="flex flex-wrap items-center justify-between gap-x-compact">
                                        <button
                                            type="button"
                                            className="min-w-0 text-left text-content-info hover:underline"
                                            onClick={() => {
                                                setAccountId(null);
                                                onLine(c.line);
                                            }}
                                        >
                                            {statementLabel(c.label, locale)}
                                        </button>
                                        <span className="ml-auto text-content-emphasis">{money(c.minor)}</span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                    {found.kind === 'LEAF' && (
                        <section className="space-y-compact">
                            <Heading level={3}>{t('line.accounts')}</Heading>
                            {found.accounts.length === 0 ? (
                                <p className="text-sm text-content-muted">{t('line.accountsEmpty')}</p>
                            ) : (
                                <ul className="space-y-default text-sm">
                                    {found.accounts.map((a) => (
                                        <li key={a.accountId} className="space-y-compact">
                                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                                <span className="min-w-0 break-words text-content-default">
                                                    <span className="font-mono text-content-emphasis">{a.code}</span> {a.label}
                                                </span>
                                                <span className="ml-auto text-content-emphasis">{money(a.minor)}</span>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    id={`erp-statement-account-${a.code}`}
                                                    aria-expanded={accountId === a.accountId}
                                                    aria-label={t(accountId === a.accountId ? 'line.hideAria' : 'line.showAria', { account: `${a.code} ${a.label}` })}
                                                    onClick={() => setAccountId((had) => (had === a.accountId ? null : a.accountId))}
                                                >
                                                    {t(accountId === a.accountId ? 'line.hide' : 'line.show')}
                                                </Button>
                                            </div>
                                            {accountId === a.accountId && <LineEntries bookId={set.bookId} setId={set.id} line={line} accountId={a.accountId} />}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
