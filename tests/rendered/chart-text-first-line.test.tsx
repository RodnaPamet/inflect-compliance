/**
 * @jest-environment jsdom
 *
 * The labels of the charts stand where they stood (`patches/@visx+text+4.0.0.patch`).
 *
 * `@visx/text` asked `reduce-css-calc` where the first line of a label starts: a
 * calculator and a CSS parser, 25 KB in every page with a chart, for one sum. Its
 * calculator has a method called `eval`, which the nightly security scan names on
 * those pages (rule 10110). The patch does the sum itself. The values below are
 * the package's own, written down before the change.
 */
import { render } from '@testing-library/react';
import { Text } from '@visx/text';
import fs from 'node:fs';
import path from 'node:path';

const firstLine = (props: Partial<React.ComponentProps<typeof Text>>): string | null | undefined =>
    render(
        <svg>
            <Text {...props}>{'Expected loss'}</Text>
        </svg>,
    ).container.querySelector('tspan')?.getAttribute('dy');

describe('where the first line of a chart label starts', () => {
    it.each([
        ['start', '0.71em'],
        ['middle', '0.355em'],
        ['end', '0em'],
        [undefined, '0em'],
    ] as const)('one line, anchored at its %s: %s', (verticalAnchor, dy) => {
        expect(firstLine({ verticalAnchor })).toBe(dy);
    });

    // jsdom measures every word as 0 wide, so a width below zero puts each on a line of its own.
    it.each([
        ['start', '0.71em'],
        ['middle', '-0.145em'],
        ['end', '-1em'],
    ] as const)('two lines, anchored at their %s: %s', (verticalAnchor, dy) => {
        expect(firstLine({ verticalAnchor, width: -1 })).toBe(dy);
    });

    it('reads the heights it is given', () => {
        expect(firstLine({ verticalAnchor: 'middle', width: -1, lineHeight: '1.2em', capHeight: '0.5em' })).toBe('-0.35em');
        // Two units have no sum here: CSS gets both.
        expect(firstLine({ verticalAnchor: 'middle', width: -1, lineHeight: '16px' })).toBe('calc(-0.5 * 16px + 0.5 * 0.71em)');
    });
});

it.each(['esm', 'lib'])('the %s build of the package does not bring the calculator', (build) => {
    const source = fs.readFileSync(path.join(process.cwd(), 'node_modules/@visx/text', build, 'hooks/useText.js'), 'utf8');
    expect(source).toContain('function firstLineAt(');
    expect(source).not.toMatch(/(?:from |require\()['"]reduce-css-calc/);
});
