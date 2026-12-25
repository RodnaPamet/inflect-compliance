'use client';

/**
 * The links of an answer (Islestone module 6.4b): the keys in its text, and
 * what a module draws below it. Only a record the server sent with the answer
 * is linked (`src/app-layer/ai/assistant/records.ts`), to the page its module
 * declares for the kind.
 */
import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';

import { textLinkVariants } from '@inflect/ui/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { wordsIn, type AnswerRecords } from '@/app-layer/ai/assistant/records';
import { MODULE_ASSISTANTS } from '@/lib/modules/assistant';
import type { ModuleAnswerRecord } from '@/lib/modules/assistant-types';

/** A record with the address of its page. */
export interface LinkedRecord extends ModuleAnswerRecord {
    readonly href: string;
}

/** What a module draws the records of one answer from. */
export interface ModuleRecordsProps {
    readonly records: readonly LinkedRecord[];
    /** Called when a link takes the person to its page: the sheet, which lies over the page, closes. */
    readonly onFollow: () => void;
}

/** What a module shows the proposals of one answer from, to the person who asked (6.4c). */
export interface ModuleSuggestionsProps {
    readonly ids: readonly string[];
    readonly onFollow: () => void;
    /** What stands in the card's place where the module cannot show them. */
    readonly fallback: ReactNode;
}

/** One module's records with their pages. A kind this build does not know, from a newer server, is left out. */
export function linkedRecords({ module, items }: AnswerRecords, tenantHref: (path: string) => string): LinkedRecord[] {
    const pages = MODULE_ASSISTANTS[module]?.recordPages ?? {};
    return items.flatMap((record) =>
        Object.hasOwn(pages, record.kind) ? [{ ...record, href: tenantHref(`${pages[record.kind]}/${encodeURIComponent(record.ref)}`) }] : [],
    );
}

/**
 * A link out of an answer. Followed without leaving the workspace's shell, so
 * the conversation is still there when the assistant is opened again. Opened
 * in another tab, it leaves the sheet where it is.
 */
export function AnswerLink({ href, onFollow, className, children }: { href: string; onFollow: () => void; className?: string; children: ReactNode }) {
    return (
        <Link
            href={href}
            prefetch={false}
            onClick={(e) => {
                if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) onFollow();
            }}
            className={cn(textLinkVariants({ tone: 'underline' }), 'inline wrap-anywhere', className)}
        >
            {children}
        </Link>
    );
}

/** The answer as text, its records' keys as links. */
export function AnswerText({ text, records, onFollow }: { text: string } & ModuleRecordsProps) {
    const hrefs = new Map(records.map((r) => [r.ref, r.href]));
    const found = wordsIn(text, hrefs.keys());
    return (
        <p className="whitespace-pre-wrap break-words text-sm text-content-default">
            {found.map(({ at, word }, i) => {
                const before = i === 0 ? 0 : found[i - 1]!.at + found[i - 1]!.word.length;
                return (
                    <Fragment key={at}>
                        {text.slice(before, at)}
                        <AnswerLink href={hrefs.get(word)!} onFollow={onFollow}>
                            {word}
                        </AnswerLink>
                    </Fragment>
                );
            })}
            {text.slice(found.length === 0 ? 0 : found.at(-1)!.at + found.at(-1)!.word.length)}
        </p>
    );
}
