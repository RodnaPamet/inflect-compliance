/**
 * One page as anyone with its link reads it (Islestone module 8.4e): the blocks of
 * `domain/pm/public-view.ts`, each drawn by name, on the server and with no script. The
 * look is the module's own page text (`page-text.css`); the editor is not here.
 *
 * What leads out of the page is a word for what it is. A link to somewhere else opens in
 * the reader's own tab, tells that site nothing of where it was, and lends it no weight
 * with a search engine.
 */
import { Fragment, type ReactNode } from 'react';

import type { PublicBlock, PublicCell, PublicInline, PublicPageView } from '@/app-layer/domain/pm/public-view';
import '@/components/pm/pages/editor/page-text.css';
import type { WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import { publicPicturePath } from '@/lib/pm/public-links/paths';
import { Heading } from '@inflect/ui/components/ui/typography';

interface Drawing {
    readonly token: string;
    readonly t: WorkspaceTranslator;
    /** The next table's number: its box is a landmark, and two of one name cannot be told apart. */
    readonly nextTable: () => number;
}

export function PublicPage({ view, token, t }: { view: PublicPageView } & Pick<Drawing, 'token' | 't'>) {
    let tables = 0;
    const drawing: Drawing = { token, t, nextTable: () => ++tables };
    return (
        <article className="space-y-default">
            <Heading level={1} className="break-words">
                {view.title}
            </Heading>
            {view.blocks.some((b) => b.is !== 'paragraph' || b.content.length > 0) ? (
                // The text's own padding is the editor's; here it stands on the title's line.
                <div className="pm-page-text -mx-4">{drawBlocks(view.blocks, drawing)}</div>
            ) : (
                <p className="text-sm text-content-muted">{t('emptyPage')}</p>
            )}
        </article>
    );
}

// The text is finished when it is drawn, so a block's place in it is what tells it from the next.
const drawBlocks = (blocks: readonly PublicBlock[], d: Drawing): ReactNode => blocks.map((block, i) => <Fragment key={i}>{drawBlock(block, d)}</Fragment>);
const drawInlines = (inlines: readonly PublicInline[], d: Drawing): ReactNode => inlines.map((inline, i) => <Fragment key={i}>{drawInline(inline, d)}</Fragment>);

const TAGS = { bold: 'strong', italic: 'em', strike: 's', code: 'code' } as const;
const HEADINGS = { 1: 'h1', 2: 'h2', 3: 'h3' } as const;

function drawInline(inline: PublicInline, d: Drawing): ReactNode {
    if (inline.is === 'break') return <br />;
    if (inline.is === 'reference') return <span className="pm-page-ref pm-page-ref-none">{d.t(`reference.${inline.to}`)}</span>;
    const styled = (inline.styles ?? []).reduce<ReactNode>((inner, style) => {
        const Tag = TAGS[style];
        return <Tag>{inner}</Tag>;
    }, inline.text);
    if (!inline.href) return styled;
    return (
        <a href={inline.href} rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">
            {styled}
        </a>
    );
}

function drawBlock(block: PublicBlock, d: Drawing): ReactNode {
    switch (block.is) {
        case 'paragraph':
            return <p>{block.content.length > 0 ? drawInlines(block.content, d) : <br />}</p>;
        case 'heading': {
            const Tag = HEADINGS[block.level];
            return <Tag id={block.anchor}>{drawInlines(block.content, d)}</Tag>;
        }
        case 'list': {
            const items = block.items.map((item, i) => <li key={i}>{drawBlocks(item, d)}</li>);
            return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
        }
        case 'quote':
            return <blockquote>{drawBlocks(block.blocks, d)}</blockquote>;
        case 'code':
            return (
                <pre>
                    <code>{block.text}</code>
                </pre>
            );
        case 'rule':
            return <hr />;
        case 'table':
            return <Table rows={block.rows} number={d.nextTable()} d={d} />;
        case 'toggle':
            return (
                <details>
                    <summary className="cursor-pointer font-semibold">{block.summary.length > 0 ? drawInlines(block.summary, d) : d.t('toggle')}</summary>
                    <div className="mt-2 pl-4">{drawBlocks(block.blocks, d)}</div>
                </details>
            );
        case 'callout':
            return (
                <div role="note" data-callout="" data-tone={block.tone}>
                    {drawBlocks(block.blocks, d)}
                </div>
            );
        case 'contents':
            return block.headings.length === 0 ? null : (
                <nav aria-label={d.t('contents')}>
                    <ul>
                        {block.headings.map((h) => (
                            <li key={h.anchor} style={{ marginInlineStart: `${h.level - 1}rem` }}>
                                <a href={`#${h.anchor}`}>{drawInlines(h.content, d)}</a>
                            </li>
                        ))}
                    </ul>
                </nav>
            );
        case 'reference':
            return <p className="pm-page-embed pm-page-ref-none">{d.t(`reference.${block.to}`)}</p>;
        case 'picture':
            return (
                <div data-page-image="">
                    {/* eslint-disable-next-line @next/next/no-img-element -- the picture is read through the link's own route, never by the image optimiser, which would keep a copy. */}
                    <img src={publicPicturePath(d.token, block.ref)} alt={d.t('picture')} width={block.width} height={block.height} loading="lazy" decoding="async" />
                </div>
            );
        case 'missingPicture':
            return <p className="pm-page-image-note">{d.t('missingPicture')}</p>;
        default: {
            const unknownBlock: never = block;
            void unknownBlock;
            return null;
        }
    }
}

/** A wide table scrolls in its own box, by touch and by keyboard, so that the page never does. */
function Table({ rows, number, d }: { rows: readonly PublicCell[][]; number: number; d: Drawing }) {
    const columns = Math.max(1, ...rows.map((row) => row.reduce((n, cell) => n + (cell.colspan ?? 1), 0)));
    return (
        <div className="tableWrapper" role="region" aria-label={d.t('table', { number })} tabIndex={0}>
            <table style={{ minWidth: `${columns * 7}rem` }}>
                <tbody>
                    {rows.map((row, i) => (
                        <tr key={i}>
                            {row.map((cell, j) => {
                                const Tag = cell.header ? 'th' : 'td';
                                return (
                                    <Tag key={j} colSpan={cell.colspan} rowSpan={cell.rowspan} style={cell.align ? { textAlign: cell.align } : undefined}>
                                        {drawBlocks(cell.blocks, d)}
                                    </Tag>
                                );
                            })}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
