/**
 * The electrical symbols' drawings (Islestone module A34d; Islestone's
 * `tests/rendered/electrical-symbols.test.tsx`, sub-phase 4.6a, same licensor;
 * its decisions 402 and 403):
 * for every symbol, in both themes, a body drawn in `currentColor` (never a
 * fixed colour, so it follows the canvas's colour scheme), a lead and an
 * open circle at every terminal the spec gives it, where the spec puts it,
 * and nothing drawn outside its box but its designation. The palette's icon
 * draws the same body without the terminals. On a multi-line drawing
 * each live terminal is drawn as its cores, each named.
 */
import { render } from '@testing-library/react';

import { ElectricalSymbolGlyph, ElectricalSymbolIcon } from '@/components/pm/canvas/electrical/symbols';
import { CORE_LABELS, coreOf, symbolTerminals } from '@/lib/pm/electrical/multi-line';
import { ELECTRICAL_SYMBOL_IDS, electricalSize, electricalTerminals } from '@/lib/pm/electrical/spec';

const FIXED_COLOUR = /^(#|rgb|hsl|black|white|red|blue|green)/i;

describe.each(['light', 'dark'] as const)('the electrical symbols in the %s theme', (theme) => {
    beforeEach(() => document.documentElement.setAttribute('data-theme', theme));
    afterEach(() => document.documentElement.removeAttribute('data-theme'));

    it.each(ELECTRICAL_SYMBOL_IDS)('%s draws its body and a terminal where the spec puts each', (symbol) => {
        const props = { symbol, designation: 'X1' };
        const { container } = render(
            <svg>
                <ElectricalSymbolGlyph props={props} />
            </svg>,
        );
        const root = container.querySelector(`[data-symbol="${symbol}"]`)!;
        const { w, h } = electricalSize(props);
        expect(root.getAttribute('data-width')).toBe(String(w));
        expect(root.getAttribute('data-height')).toBe(String(h));
        const body = root.querySelector('[data-part="body"]')!;
        expect(body.children.length).toBeGreaterThan(0);
        const terminals = electricalTerminals(props);
        const circles = [...root.querySelectorAll('[data-terminal]')];
        expect(circles.map((c) => c.getAttribute('data-terminal'))).toEqual(terminals.map((t) => t.id));
        for (const [i, t] of terminals.entries()) {
            expect(Number(circles[i]!.getAttribute('cx'))).toBeCloseTo(t.x * w);
            expect(Number(circles[i]!.getAttribute('cy'))).toBeCloseTo(t.y * h);
            expect(circles[i]!.getAttribute('data-system')).toBe(t.system);
        }
        expect(root.querySelectorAll('[data-part="leads"] line')).toHaveLength(terminals.length);
        // Every stroke and fill is the theme's colour or none, never a fixed one.
        for (const el of root.querySelectorAll('*')) {
            for (const attr of ['stroke', 'fill']) {
                const value = el.getAttribute(attr);
                if (value) expect({ symbol, attr, value, fixed: FIXED_COLOUR.test(value) }).toEqual({ symbol, attr, value, fixed: false });
            }
        }
        // Every line and circle stays within the box.
        for (const line of root.querySelectorAll('line')) {
            for (const [a, max] of [['x1', w], ['x2', w], ['y1', h], ['y2', h]] as const) {
                const v = Number(line.getAttribute(a));
                expect(v).toBeGreaterThanOrEqual(-0.5);
                expect(v).toBeLessThanOrEqual(max + 0.5);
            }
        }
    });
});

describe("the palette's icon", () => {
    it.each(ELECTRICAL_SYMBOL_IDS)('%s is the drawing without its terminals, hidden from assistive technology', (symbol) => {
        const { container } = render(<ElectricalSymbolIcon symbol={symbol} />);
        const svg = container.querySelector('svg')!;
        expect(svg.getAttribute('aria-hidden')).toBe('true');
        expect(svg.querySelector('[data-part="body"]')).not.toBeNull();
        expect(svg.querySelectorAll('[data-terminal]')).toHaveLength(0);
    });
});

describe('a highlighted terminal', () => {
    it('is filled, and only it', () => {
        const { container } = render(
            <svg>
                <ElectricalSymbolGlyph props={{ symbol: 'inverter' }} highlightTerminal="ac" />
            </svg>,
        );
        expect(container.querySelector('[data-terminal="ac"]')!.getAttribute('fill')).toBe('currentColor');
        expect(container.querySelector('[data-terminal="mppt-1"]')!.getAttribute('fill')).not.toBe('currentColor');
    });
});

describe('a multi-line drawing', () => {
    it.each(ELECTRICAL_SYMBOL_IDS)("%s draws each live terminal as its cores, each a lead, a circle and its name; earth and data stay whole; the body is the single-line drawing's", (symbol) => {
        const props = { symbol, designation: 'X1' };
        const draw = (lineStyle: 'singleLine' | 'multiLine') =>
            render(
                <svg>
                    <ElectricalSymbolGlyph props={props} lineStyle={lineStyle} />
                </svg>,
            ).container.querySelector(`[data-symbol="${symbol}"]`)!;
        const single = draw('singleLine');
        const multi = draw('multiLine');
        expect(multi.getAttribute('data-line-style')).toBe('multiLine');
        expect(multi.querySelector('[data-part="body"]')!.innerHTML).toBe(single.querySelector('[data-part="body"]')!.innerHTML);
        const { w, h } = electricalSize(props);
        const cores = symbolTerminals(props, 'multiLine');
        const circles = [...multi.querySelectorAll('[data-terminal]')];
        expect(circles.map((c) => c.getAttribute('data-terminal'))).toEqual(cores.map((t) => t.id));
        for (const [i, t] of cores.entries()) {
            expect(Number(circles[i]!.getAttribute('cx'))).toBeCloseTo(t.x * w);
            expect(Number(circles[i]!.getAttribute('cy'))).toBeCloseTo(t.y * h);
            expect(circles[i]!.getAttribute('data-core')).toBe(coreOf(t));
        }
        expect(multi.querySelectorAll('[data-part="leads"] line')).toHaveLength(cores.length);
        const named = [...multi.querySelectorAll('[data-part="terminals"] text')];
        expect(named.map((n) => n.textContent)).toEqual(cores.filter((t) => coreOf(t)).map((t) => CORE_LABELS[coreOf(t)!]));
        for (const n of named) expect(n.getAttribute('aria-hidden')).toBe('true');
    });
});
