/**
 * Builds electrical drawings for the checks' tests (Islestone module A34a;
 * Islestone's `tests/helpers/electrical-drawing.ts`, sub-phase 4.6c, same
 * licensor): symbols, conductors and the terminal bindings joining them, as the
 * editor and the store path hold them. Positions play no part in the checks, so
 * none are set.
 */
import { CONDUCTOR_SHAPE_TYPE, ELECTRICAL_SHAPE_TYPE, TERMINAL_BINDING_TYPE, type TerminalSystem } from '@/lib/pm/electrical/spec';
import type { DrawingBinding, DrawingShape, ElectricalDrawing } from '@/lib/pm/electrical/checks/graph';

export class DrawingBuilder {
    readonly shapes: DrawingShape[] = [];
    readonly bindings: DrawingBinding[] = [];
    private bindingCount = 0;

    symbol(id: string, symbol: string, values: Record<string, unknown> = {}): this {
        this.shapes.push({ id, type: ELECTRICAL_SHAPE_TYPE, props: { symbol, designation: id.replace(/^shape:/, '').toUpperCase(), ...values } });
        return this;
    }

    /** A conductor from one terminal to another; `null` leaves that end loose. */
    wire(id: string, from: [string, string] | null, to: [string, string] | null, system: TerminalSystem, values: Record<string, unknown> = {}): this {
        this.shapes.push({ id, type: CONDUCTOR_SHAPE_TYPE, props: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, route: 'straight', system, designation: '', ...values } });
        for (const [end, at] of [['start', from], ['end', to]] as const) {
            if (!at) continue;
            this.bindingCount += 1;
            this.bindings.push({
                id: `binding:${String(this.bindingCount).padStart(4, '0')}`,
                type: TERMINAL_BINDING_TYPE,
                fromId: id,
                toId: at[0],
                props: { end, terminalId: at[1] },
            });
        }
        return this;
    }

    build(): ElectricalDrawing {
        return { shapes: [...this.shapes], bindings: [...this.bindings] };
    }
}

export const drawing = () => new DrawingBuilder();

/** A module datasheet in the range of a common 400 Wp module. */
export const MODULE = {
    manufacturer: 'Acme',
    model: 'M400',
    pmaxWp: 400,
    vocV: 37,
    vmpV: 31,
    iscA: 13.6,
    impA: 12.9,
    tempCoeffVocPctPerK: -0.28,
    maxSystemVoltageV: 1000,
    maxSeriesFuseA: 25,
} as const;

/** An inverter datasheet in the range of a common 5 kW single-phase inverter. */
export const INVERTER = {
    mpptInputs: 1,
    acConnection: 'AC1',
    ratedAcPowerKw: 5,
    maxAcCurrentA: 22,
    maxDcVoltageV: 600,
    mpptMinV: 90,
    mpptMaxV: 550,
    maxInputCurrentA: 16,
    maxShortCircuitCurrentA: 20,
    requiredRcdType: 'A',
    maxDcAcRatio: 1.5,
} as const;

/** A design basis a temperate site might use. */
export const BASIS = { minDesignTempC: -10, maxCellTempC: 70, voltageDropLimitDcPct: 1, voltageDropLimitAcPct: 1 } as const;
