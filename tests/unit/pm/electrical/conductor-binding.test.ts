/**
 * What a conductor may be bound by (Islestone module A34d; Islestone's
 * `tests/unit/electrical/conductor-binding.test.ts`, sub-phase 4.6c's fix of
 * 4.6a, same licensor): tldraw asks
 * both shapes' utils before it creates a binding (`Editor.canBindShapes`), so
 * a conductor util refusing every binding made tldraw drop each terminal
 * binding the starter or a dragged end asked for, and no conductor was ever
 * joined in a live editor. A conductor takes its own ends' terminal bindings
 * and nothing else; an arrow never binds to it.
 */
import { conductorCanBind } from '@/components/pm/canvas/electrical/electrical-tldraw';
import { CONDUCTOR_SHAPE_TYPE, ELECTRICAL_SHAPE_TYPE, TERMINAL_BINDING_TYPE } from '@/lib/pm/electrical/spec';

describe('conductorCanBind', () => {
    it("takes its own ends' terminal bindings", () => {
        expect(conductorCanBind({ fromShapeType: CONDUCTOR_SHAPE_TYPE, bindingType: TERMINAL_BINDING_TYPE })).toBe(true);
    });

    it('takes no other binding, and is never bound to', () => {
        expect(conductorCanBind({ fromShapeType: 'arrow', bindingType: 'arrow' })).toBe(false);
        expect(conductorCanBind({ fromShapeType: CONDUCTOR_SHAPE_TYPE, bindingType: 'arrow' })).toBe(false);
        expect(conductorCanBind({ fromShapeType: ELECTRICAL_SHAPE_TYPE, bindingType: TERMINAL_BINDING_TYPE })).toBe(false);
    });
});
