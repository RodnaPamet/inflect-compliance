/**
 * The electrical geometry (Islestone module A34a; Islestone's
 * `tests/unit/electrical/geometry.test.ts`, sub-phase 4.6a, same licensor;
 * `src/lib/pm/electrical/geometry.ts`): a terminal's point on the canvas through
 * its symbol's place and turn, the nearest terminal within the join radius, a
 * conductor's route, and the quarter turn.
 */
import { conductorNamePoint, conductorPath, corePlace, nearestTerminal, snapQuarterTurn, terminalPagePoint, toPage } from '@/lib/pm/electrical/geometry';
import { TERMINAL_JOIN_RADIUS } from '@/lib/pm/electrical/spec';

const inverter = { id: 'shape:inv', x: 100, y: 200, rotation: 0, props: { symbol: 'inverter' } };

describe('electrical geometry', () => {
    it("puts a terminal on the canvas through its symbol's place and turn", () => {
        expect(terminalPagePoint(inverter, 'mppt-1')).toEqual({ x: 150, y: 200 });
        expect(terminalPagePoint(inverter, 'ac')).toEqual({ x: 150, y: 300 });
        expect(terminalPagePoint(inverter, 'nope')).toBeNull();
        const turned = { ...inverter, rotation: Math.PI / 2 };
        const ac = terminalPagePoint(turned, 'ac')!;
        // A quarter turn about the box's top-left: (50, 100) goes to (-100, 50).
        expect(ac.x).toBeCloseTo(0);
        expect(ac.y).toBeCloseTo(250);
        expect(toPage({ x: 0, y: 0, rotation: Math.PI }, { x: 1, y: 2 }).x).toBeCloseTo(-1);
    });

    it('finds the nearest terminal within the join radius, the earlier symbol on a tie', () => {
        const other = { ...inverter, id: 'shape:inv2' };
        expect(nearestTerminal([inverter, other], { x: 152, y: 203 })).toMatchObject({ symbolId: 'shape:inv', terminalId: 'mppt-1' });
        expect(nearestTerminal([inverter], { x: 150 + TERMINAL_JOIN_RADIUS + 1, y: 200 })).toBeNull();
        expect(nearestTerminal([inverter], { x: 150, y: 300 - TERMINAL_JOIN_RADIUS })).toMatchObject({ terminalId: 'ac' });
    });

    it("finds a multi-line drawing's cores (4.6h): + and − 3 units either side of the single-line terminal, the nearer one taken", () => {
        expect(terminalPagePoint(inverter, 'mppt-1.plus', 'multiLine')).toEqual({ x: 147, y: 200 });
        expect(terminalPagePoint(inverter, 'mppt-1.minus', 'multiLine')).toEqual({ x: 153, y: 200 });
        expect(terminalPagePoint(inverter, 'mppt-1', 'multiLine')).toBeNull();
        expect(terminalPagePoint(inverter, 'mppt-1.plus')).toBeNull();
        expect(nearestTerminal([inverter], { x: 148, y: 202 }, TERMINAL_JOIN_RADIUS, 'multiLine')).toMatchObject({ terminalId: 'mppt-1.plus' });
        expect(nearestTerminal([inverter], { x: 152, y: 202 }, TERMINAL_JOIN_RADIUS, 'multiLine')).toMatchObject({ terminalId: 'mppt-1.minus' });
        // The earth stays one terminal.
        expect(terminalPagePoint(inverter, 'pe', 'multiLine')).toEqual(terminalPagePoint(inverter, 'pe'));
    });

    it('routes a conductor straight, or down, across and down', () => {
        expect(conductorPath({ x: 0, y: 0 }, { x: 10, y: 40 }, 'straight')).toEqual([{ x: 0, y: 0 }, { x: 10, y: 40 }]);
        expect(conductorPath({ x: 0, y: 0 }, { x: 10, y: 40 }, 'orthogonal')).toEqual([{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 10, y: 20 }, { x: 10, y: 40 }]);
        expect(conductorPath({ x: 0, y: 0 }, { x: 0, y: 40 }, 'orthogonal')).toHaveLength(2);
    });

    it("knows a conductor's place among its circuit's cores by the terminals it is joined to", () => {
        expect(corePlace('DC', ['mppt-1.minus'])).toEqual({ index: 1, of: 2 });
        // The neutral is the second of two, or the fourth of four.
        expect([corePlace('AC1', ['ac.n']), corePlace('AC3', ['ac.n'])]).toEqual([{ index: 1, of: 2 }, { index: 3, of: 4 }]);
        expect(corePlace('AC3', ['free-end', 'out-2.l2'])).toEqual({ index: 1, of: 4 });
        // A single-line terminal, the earth, no terminal, and a core of another system.
        expect([corePlace('DC', ['mppt-1']), corePlace('PE', ['pe']), corePlace('AC3', []), corePlace('DC', ['ac.l1'])]).toEqual([null, null, null, null]);
    });

    /** Four cores side by side, from a symbol's edge to another's: their routes. */
    const CORES = [0, 1, 2, 3].map((index) => ({ index, of: 4 }));
    const across = (dx: number, dy: number, route: 'straight' | 'orthogonal') => CORES.map((place) => ({ place, path: conductorPath({ x: 6 * place.index, y: 0 }, { x: 6 * place.index + dx, y: dy }, route, place) }));

    it.each([[200, 120], [-200, 120], [200, -120], [-200, -120], [200, 8]])('turns the cores of one circuit apart, none crossing another (across %d, down %d)', (dx, dy) => {
        const routes = across(dx, dy, 'orthogonal').map((r) => r.path);
        const heights = routes.map((r) => r[1]!.y);
        expect(new Set(heights).size).toBe(4);
        for (const y of heights) expect(y > Math.min(0, dy) && y < Math.max(0, dy)).toBe(true);
        for (const a of routes) {
            for (const b of routes) {
                if (a === b) continue;
                const run = [a[1]!, a[2]!];
                for (const down of [[b[0]!, b[1]!], [b[2]!, b[3]!]] as const) {
                    const meets = down[0].x > Math.min(run[0].x, run[1].x) && down[0].x < Math.max(run[0].x, run[1].x) && run[0].y > Math.min(down[0].y, down[1].y) && run[0].y < Math.max(down[0].y, down[1].y);
                    expect(meets).toBe(false);
                }
            }
        }
    });

    it('leaves a conductor that is no core on the middle of its way, its name beside it', () => {
        const alone = conductorPath({ x: 0, y: 0 }, { x: 10, y: 40 }, 'orthogonal');
        expect(alone[1]!.y).toBe(20);
        expect(conductorNamePoint(alone)).toEqual({ x: 11, y: 16 });
        expect(conductorNamePoint(conductorPath({ x: 0, y: 0 }, { x: 0, y: 40 }, 'straight'))).toEqual({ x: 6, y: 16 });
    });

    it.each([
        ['down', across(0, 200, 'straight')],
        ['across, down and across', across(200, 120, 'orthogonal')],
        ['the other way', across(-200, 120, 'orthogonal')],
        // A symbol turned a quarter: its cores lie under one another, in either order.
        ['to the side', CORES.map((place) => ({ place, path: conductorPath({ x: 0, y: 6 * place.index }, { x: 200, y: 6 * place.index }, 'straight', place) }))],
        ['to the side, turned over', CORES.map((place) => ({ place, path: conductorPath({ x: 0, y: -6 * place.index }, { x: 200, y: -6 * place.index }, 'straight', place) }))],
    ])("writes the cores' names under one another, on none of the lines (%s)", (_, routes) => {
        const names = routes.map(({ path, place }) => conductorNamePoint(path, place));
        const rows = names.map((n) => n.y).sort((a, b) => a - b);
        // Letters 11 units high.
        for (let i = 1; i < rows.length; i++) expect(rows[i]! - rows[i - 1]!).toBeGreaterThanOrEqual(11);
        for (const name of names) {
            for (const { path } of routes) {
                const half = Math.floor((path.length - 1) / 2);
                const [from, to] = [path[half]!, path[half + 1]!];
                if (from.y === to.y) expect(name.y).toBeLessThan(from.y);
                else expect(name.x).toBeGreaterThan(from.x);
            }
        }
    });

    it('snaps a turn to the nearest quarter, within one turn', () => {
        expect(snapQuarterTurn(0.1)).toBe(0);
        expect(snapQuarterTurn(Math.PI / 2 + 0.2)).toBeCloseTo(Math.PI / 2);
        expect(snapQuarterTurn(-Math.PI / 2)).toBeCloseTo((3 * Math.PI) / 2);
        expect(snapQuarterTurn(Number.NaN)).toBe(0);
    });
});
