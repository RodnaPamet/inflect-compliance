/**
 * WHAT A STATUS SAYS CAN BE READ (WCAG 1.4.3, 4.5:1), ON THE GROUNDS IT STANDS ON.
 *
 * `token-contrast-content-brand.test.ts` holds the brand's text to the floor; the
 * status colours had nothing that did. In the dark theme the red of "Urgent" was
 * 3.94:1 on a card and the blue of a link or a badge 4.29:1, 3.62:1 inside its own
 * badge: both were the stop that reads well on the page, which is darker than the
 * cards. The ratio is computed from the declarations, with the tints laid over the
 * ground they stand on, so a colour changed later meets the same floor. On
 * `--bg-elevated` (menus and popovers), the lightest ground of the dark theme, the
 * bare text is held to it: the green was 4.46:1 there.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { codeOf, cssCodeOf } from '../helpers/source-blocks';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');
const CSS = cssCodeOf(read('src/styles/tokens.css'));

type Colour = { rgb: number[]; alpha: number };
const THEMES = { dark: 0, light: 1 } as const;
type Theme = keyof typeof THEMES;

/** A token's colour in a theme: the dark palette is declared first, on `:root`, and the light one after it. */
function token(name: string, theme: Theme): Colour {
    const declared = [...CSS.matchAll(new RegExp(`^\\s*--${name}:\\s*([^;]+);`, 'gm'))].map((m) => m[1].trim());
    expect({ name, declared: declared.length }).toEqual({ name, declared: 2 });
    const value = declared[THEMES[theme]];
    const alias = /^var\(--([\w-]+)\)$/.exec(value);
    if (alias) return token(alias[1], theme);
    if (/^#[0-9a-f]{6}$/i.test(value)) return { rgb: [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)), alpha: 1 };
    const parts = /^rgba\(([^)]+)\)$/.exec(value)?.[1].split(',').map(Number) ?? [];
    expect({ name, value, parts: parts.length }).toEqual({ name, value, parts: 4 });
    return { rgb: parts.slice(0, 3), alpha: parts[3] };
}

/** One colour laid over another that is not see-through. */
const over = (top: Colour, ground: number[]) => top.rgb.map((c, i) => c * top.alpha + ground[i] * (1 - top.alpha));

function luminance(rgb: number[]): number {
    const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: number[], b: number[]): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

/** The grounds of the product, each bare and under the tints text is written on. */
function grounds(theme: Theme, tints: string[]): Array<[string, number[]]> {
    return ['bg-page', 'bg-default', 'bg-muted'].flatMap((name) => {
        const bare = token(name, theme).rgb;
        return [[name, bare] as [string, number[]], ...tints.map((tint): [string, number[]] => [`${tint} on ${name}`, over(token(tint, theme), bare)])];
    });
}

/** The grounds on which a text falls under the floor, with the ratio it has. */
const tooFaint = (rgbOn: (ground: number[]) => number[], on: Array<[string, number[]]>) =>
    on.map(([name, ground]) => `${name}: ${contrast(rgbOn(ground), ground).toFixed(2)}`).filter((line) => Number(line.split(': ')[1]) < 4.5);

describe.each(['dark', 'light'] as const)('text in a status colour, %s theme', (theme) => {
    it.each(['error', 'info', 'success', 'warning', 'attention'])('%s can be read on a card, the page and its own badge', (status) => {
        const text = token(`content-${status}`, theme).rgb;
        expect(tooFaint(() => text, grounds(theme, ['bg-subtle', `bg-${status}`]))).toEqual([]);
        expect(tooFaint(() => text, [['bg-elevated', token('bg-elevated', theme).rgb]])).toEqual([]);
    });

    it('the count on a tab can be read, faded as it is, chosen or not', () => {
        const shell = codeOf(read('src/components/layout/EntityDetailLayout.tsx'));
        const alpha = Number(/className="ml-1 text-xs tabular-nums opacity-(\d+)"/.exec(shell)?.[1]) / 100;
        expect(alpha).toBeGreaterThan(0);
        for (const tone of ['content-muted', 'content-emphasis']) {
            const text = { rgb: token(tone, theme).rgb, alpha };
            expect({ tone, faint: tooFaint((ground) => over(text, ground), grounds(theme, ['bg-shaded'])) }).toEqual({ tone, faint: [] });
        }
    });
});
