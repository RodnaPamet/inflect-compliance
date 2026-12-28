/**
 * The electrical geometry (Islestone module A34a; Islestone's
 * `tests/unit/electrical/geometry.test.ts`, sub-phase 4.6a, same licensor;
 * `src/lib/pm/electrical/geometry.ts`): a terminal's point on the canvas through
 * its symbol's place and turn, the nearest terminal within the join radius, a
 * conductor's route, and the quarter turn.
 */
import { conductorPath, nearestTerminal, snapQuarterTurn, terminalPagePoint, toPage } from '@/lib/pm/electrical/geometry';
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

    it('snaps a turn to the nearest quarter, within one turn', () => {
        expect(snapQuarterTurn(0.1)).toBe(0);
        expect(snapQuarterTurn(Math.PI / 2 + 0.2)).toBeCloseTo(Math.PI / 2);
        expect(snapQuarterTurn(-Math.PI / 2)).toBeCloseTo((3 * Math.PI) / 2);
        expect(snapQuarterTurn(Number.NaN)).toBe(0);
    });
});
