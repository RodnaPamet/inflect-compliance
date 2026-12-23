/**
 * The agent-flow canvas on a REAL tldraw editor (Phase 3,
 * docs/ai-architecture/langflow.md).
 *
 * The canvas owns geometry and nothing else, so what is read is the store and
 * the two callbacks: one shape per step and one dashed arrow per connection, a
 * move reported as a layout change and as nothing more, a step that cannot be
 * deleted from the canvas, and a read-only diff view. Beside the store, each
 * connection carries a button that says why it is dashed.
 */
import { installTldrawJsdomShims } from '../helpers/tldraw-jsdom';

installTldrawJsdomShims();

// A key keeps its parameters, so a test reads which steps a sentence names.
jest.mock('next-intl', () => ({
    useTranslations: () => (key: string, params?: Record<string, unknown>) =>
        params ? `${key} ${Object.values(params).join(' | ')}` : key,
    useLocale: () => 'en',
}));

import type * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Box, type Editor } from 'tldraw';

import { AgentFlowCanvas, stepShapeId, type AgentFlowCanvasProps } from '@/components/processes/agent-flow/AgentFlowCanvas';
import { AGENT_FLOW_NODE_SHAPE_TYPE } from '@/components/processes/agent-flow/AgentFlowNodeShapeUtil';
import { AgentFlowReplayCanvas } from '@/components/processes/agent-flow/AgentFlowReplayCanvas';
import type { AgentFlow } from '@/lib/agentic/agent-flow';
import { replayOnFlow } from '@/lib/processes/agent-view/agent-run-replay';

const BASE: Omit<AgentFlowCanvasProps, 'onEditorReady'> = {
    nodes: [
        { key: 'read-1', kind: 'read', label: 'Read posture', detail: 'get_compliance_posture', problems: [], change: '' },
        { key: 'synthesis-1', kind: 'synthesis', label: 'Answer', detail: 'Writes the answer', problems: [], change: '' },
    ],
    edges: [{ from: 'read-1', to: 'synthesis-1', change: '' }],
    layout: { 'read-1': { x: 0, y: 0 }, 'synthesis-1': { x: 400, y: 0 } },
};

let rerenderCanvas: (over: Partial<AgentFlowCanvasProps>) => Promise<void> = async () => {};

async function mount(over: Partial<AgentFlowCanvasProps> = {}): Promise<Editor> {
    let editor: Editor | undefined;
    const tree = (o: Partial<AgentFlowCanvasProps>) => (
        <div style={{ width: 800, height: 600 }}>
            <AgentFlowCanvas {...BASE} {...o} onEditorReady={(e) => (editor = e)} />
        </div>
    );
    let rerender: ((ui: React.ReactElement) => void) | undefined;
    await act(async () => {
        rerender = render(tree(over)).rerender;
    });
    rerenderCanvas = async (o) => {
        await act(async () => {
            rerender?.(tree(o));
        });
    };
    if (!editor) throw new Error('the canvas did not finish mounting');
    return editor;
}

type Shape = { id: string; type: string; x: number; y: number; props: Record<string, unknown> };
const shapes = (editor: Editor) =>
    editor.store.allRecords().filter((r) => r.typeName === 'shape') as unknown as Shape[];

describe('the agent-flow canvas on a live editor', () => {
    it('draws one shape per step and one dashed arrow per connection, since order is advisory', async () => {
        const editor = await mount();
        expect(shapes(editor).filter((s) => s.type === AGENT_FLOW_NODE_SHAPE_TYPE)).toHaveLength(2);
        const arrows = shapes(editor).filter((s) => s.type === 'arrow');
        expect(arrows).toHaveLength(1);
        expect(arrows[0].props.dash).toBe('dashed');
    });

    it('a person moving a step is reported as a layout change, and nothing else is reported', async () => {
        const onMove = jest.fn();
        const onSelect = jest.fn();
        const editor = await mount({ onMove, onSelect });
        act(() => {
            editor.updateShape({ id: stepShapeId('read-1'), type: AGENT_FLOW_NODE_SHAPE_TYPE, x: 120, y: 60 });
        });
        expect(onMove.mock.calls).toEqual([[{ 'read-1': { x: 120, y: 60 } }]]);
        // The step's logic on the canvas is untouched by the move.
        const moved = editor.getShape(stepShapeId('read-1')) as unknown as Shape;
        expect(moved.props.label).toBe('Read posture');
        expect(moved.props.stepKey).toBe('read-1');
    });

    it('a step cannot be deleted from the canvas: the flow, not the drawing, says what exists', async () => {
        const editor = await mount();
        act(() => {
            editor.deleteShapes([stepShapeId('read-1')]);
        });
        expect(editor.getShape(stepShapeId('read-1'))).toBeDefined();
    });

    it('selecting a step names it to the inspector', async () => {
        const onSelect = jest.fn();
        const editor = await mount({ onSelect });
        act(() => {
            editor.select(stepShapeId('synthesis-1'));
        });
        expect(onSelect).toHaveBeenLastCalledWith('synthesis-1');
    });

    describe('the canvas and the inspector hold the same step', () => {
        const next = { key: 'read-2', kind: 'read', label: 'Read risks', detail: '', problems: [], change: '' };

        it('a step the inspector opens is selected, and is not reported back', async () => {
            const onSelect = jest.fn();
            const editor = await mount({ onSelect, selected: null });
            // As the palette does it: the step and its selection arrive together.
            await rerenderCanvas({
                onSelect,
                nodes: [...BASE.nodes, next],
                layout: { ...BASE.layout, 'read-2': { x: 0, y: 200 } },
                selected: 'read-2',
            });
            expect(editor.getOnlySelectedShapeId()).toBe(stepShapeId('read-2'));
            expect(onSelect).not.toHaveBeenCalled();
        });

        it('a step the inspector closed can be opened again by selecting the same box', async () => {
            const onSelect = jest.fn();
            const editor = await mount({ onSelect, selected: null });
            act(() => void editor.select(stepShapeId('read-1')));
            await rerenderCanvas({ onSelect, selected: 'read-1' });
            // A save closes the inspector.
            await rerenderCanvas({ onSelect, selected: null });
            expect(editor.getSelectedShapeIds()).toEqual([]);
            act(() => void editor.select(stepShapeId('read-1')));
            expect(onSelect.mock.calls).toEqual([['read-1'], ['read-1']]);
        });

        it('two boxes selected together open none, and stay selected', async () => {
            const onSelect = jest.fn();
            const editor = await mount({ onSelect, selected: null });
            act(() => void editor.select(stepShapeId('read-1')));
            await rerenderCanvas({ onSelect, selected: 'read-1' });
            act(() => void editor.select(stepShapeId('read-1'), stepShapeId('synthesis-1')));
            expect(onSelect).toHaveBeenLastCalledWith(null);
            await rerenderCanvas({ onSelect, selected: null });
            expect(editor.getSelectedShapeIds()).toHaveLength(2);
        });
    });

    it('the approver’s diff is read-only and marks each change on its step', async () => {
        const editor = await mount({
            readOnly: true,
            nodes: [
                { ...BASE.nodes[0], change: 'changed' },
                { ...BASE.nodes[1], change: 'added' },
            ],
            edges: [{ from: 'read-1', to: 'synthesis-1', change: 'added' }],
        });
        expect(editor.getInstanceState().isReadonly).toBe(true);
        expect((editor.getShape(stepShapeId('synthesis-1')) as unknown as Shape).props.change).toBe('added');
        const arrow = shapes(editor).find((s) => s.type === 'arrow');
        expect(arrow?.props.color).toBe('green');
    });

    describe('what the person can see', () => {
        const seen = (editor: Editor, key: string) => {
            const box = editor.getShapePageBounds(stepShapeId(key));
            return box !== undefined && editor.getViewportPageBounds().contains(box);
        };
        const step = (key: string) => ({ ...BASE.nodes[0], key });
        const placed = { a: { x: 0, y: 0 }, b: { x: 320, y: 0 }, c: { x: 640, y: 0 }, d: { x: 320, y: 120 } };
        const flowOf = (...keys: Array<keyof typeof placed>) => ({ nodes: keys.map(step), edges: [], layout: placed });

        it('a flow drawn step by step stays in view, and one step is not enlarged to fill the canvas', async () => {
            const editor = await mount({ nodes: [], edges: [], layout: {} });
            act(() => {
                editor.updateViewportScreenBounds(new Box(0, 0, 700, 400));
            });
            await rerenderCanvas(flowOf('a'));
            expect(editor.getZoomLevel()).toBe(1);
            expect(seen(editor, 'a')).toBe(true);
            await rerenderCanvas(flowOf('a', 'b'));
            await rerenderCanvas(flowOf('a', 'b', 'c'));
            expect(['a', 'b', 'c'].map((k) => seen(editor, k))).toEqual([true, true, true]);
        });

        it('a step a new connection moves out of view is brought back into it', async () => {
            const editor = await mount({ nodes: [], edges: [], layout: {} });
            act(() => {
                editor.updateViewportScreenBounds(new Box(0, 0, 500, 400));
            });
            await rerenderCanvas({ ...flowOf('a', 'b'), layout: { a: { x: 0, y: 0 }, b: { x: 0, y: 120 } } });
            await rerenderCanvas({ ...flowOf('a', 'b'), edges: [{ from: 'a', to: 'b', change: '' }] });
            expect([seen(editor, 'a'), seen(editor, 'b')]).toEqual([true, true]);
        });

        it('a view that already shows a new step is left as the person set it, and so is a step they left out of it', async () => {
            const editor = await mount(flowOf('a', 'b'));
            act(() => {
                editor.updateViewportScreenBounds(new Box(0, 0, 700, 400));
                editor.setCamera({ x: 40, y: 40, z: 0.5 });
            });
            const mine = { ...editor.getCamera() };
            await rerenderCanvas(flowOf('a', 'b', 'd'));
            expect(seen(editor, 'd')).toBe(true);
            // The person drags it away, and the layout they made comes back.
            act(() => {
                editor.updateShape({ id: stepShapeId('d'), type: AGENT_FLOW_NODE_SHAPE_TYPE, x: 3000, y: 0 });
            });
            await rerenderCanvas({ ...flowOf('a', 'b', 'd'), layout: { ...placed, d: { x: 3000, y: 0 } } });
            expect(seen(editor, 'd')).toBe(false);
            // Nor does laying out a step they are not looking at bring it to them.
            await rerenderCanvas({ ...flowOf('a', 'b', 'd'), layout: { ...placed, d: { x: 3000, y: 120 } } });
            expect(editor.getCamera()).toEqual(mine);
        });
    });

    describe('with tldraw calling its listeners on the next frame, as it does in a browser', () => {
        // Under Jest tldraw calls them at once, which hid that a flow redrawn by
        // the editor was reported as a move the person made.
        const raf = globalThis as { __FORCE_RAF_IN_TESTS__?: boolean };
        beforeEach(() => {
            raf.__FORCE_RAF_IN_TESTS__ = true;
        });
        afterEach(() => {
            delete raf.__FORCE_RAF_IN_TESTS__;
        });
        const nextFrames = () => act(async () => void (await new Promise((done) => setTimeout(done, 80))));

        it('a flow the editor lays out again is not a move, and cannot be undone on the canvas', async () => {
            const onMove = jest.fn();
            const editor = await mount({ onMove });
            await nextFrames();
            await rerenderCanvas({ onMove, layout: { ...BASE.layout, 'synthesis-1': { x: 0, y: 200 } } });
            await nextFrames();
            expect(editor.getShape(stepShapeId('synthesis-1'))).toMatchObject({ x: 0, y: 200 });
            expect(onMove).not.toHaveBeenCalled();
            expect(editor.getCanUndo()).toBe(false);
        });

        it('every step a person moves together is reported together', async () => {
            const onMove = jest.fn();
            const editor = await mount({ onMove });
            await nextFrames();
            act(() => {
                editor.nudgeShapes([stepShapeId('read-1'), stepShapeId('synthesis-1')], { x: 0, y: 50 });
            });
            await nextFrames();
            expect(onMove.mock.calls).toEqual([[{ 'read-1': { x: 0, y: 50 }, 'synthesis-1': { x: 400, y: 50 } }]]);
        });
    });

    it('leaving the diff redraws the edit flow: no removed step and no change marks stay behind', async () => {
        const removed = { key: 'read-9', kind: 'read' as const, label: 'Read risks', detail: 'list_risks', problems: [], change: 'removed' };
        const editor = await mount({
            readOnly: true,
            nodes: [{ ...BASE.nodes[0], change: 'changed' }, { ...BASE.nodes[1], change: 'added' }, removed],
            edges: [{ from: 'read-1', to: 'synthesis-1', change: 'added' }],
            layout: { ...BASE.layout, 'read-9': { x: 0, y: 200 } },
        });
        expect(editor.getShape(stepShapeId('read-9'))).toBeDefined();

        await rerenderCanvas({ readOnly: false });
        expect(editor.getInstanceState().isReadonly).toBe(false);
        expect(editor.getShape(stepShapeId('read-9'))).toBeUndefined();
        const marks = shapes(editor)
            .filter((s) => s.type === AGENT_FLOW_NODE_SHAPE_TYPE)
            .map((s) => s.props.change);
        expect(marks).toEqual(['', '']);
        expect(shapes(editor).find((s) => s.type === 'arrow')?.props.color).toBe('grey');

        // And a redraw while ALREADY read-only draws too.
        await rerenderCanvas({ readOnly: true });
        expect(editor.getInstanceState().isReadonly).toBe(true);
        await rerenderCanvas({ readOnly: true, nodes: [{ ...BASE.nodes[0], change: 'changed' }, BASE.nodes[1]] });
        expect(editor.getInstanceState().isReadonly).toBe(true);
        expect((editor.getShape(stepShapeId('read-1')) as unknown as Shape).props.change).toBe('changed');
    });
});

describe('each connection says why it is dashed (Phase 4.2)', () => {
    /** jsdom lays nothing out, so tldraw's viewport is 1x1: give it the canvas's size. */
    const sized = (editor: Editor) =>
        act(() => {
            editor.updateViewportScreenBounds(new Box(0, 0, 800, 600));
            editor.setCamera({ x: 0, y: 0, z: 1 });
        });
    const NAME = 'connection.label Read posture | Answer';

    it('a button on the arrow names the two steps and explains, on focus, that the order is guidance', async () => {
        sized(await mount());
        const button = screen.getByRole('button', { name: NAME });
        // Halfway along the arrow: from the first box's right edge (220) to the second's left (400).
        const at = screen.getByTestId('agent-flow-connection-read-1-synthesis-1');
        expect(parseFloat(at.style.left)).toBeCloseTo(310, 0);
        expect(parseFloat(at.style.top)).toBeCloseTo(36, 0);
        act(() => button.focus());
        expect((await screen.findByRole('tooltip')).textContent).toContain('connection.advisory');
    });

    it('a connection that leaves a checkpoint says what the checkpoint enforces', async () => {
        sized(
            await mount({
                nodes: [
                    { key: 'checkpoint-1', kind: 'checkpoint', label: 'Wait', detail: '', problems: [], change: '' },
                    BASE.nodes[1],
                ],
                edges: [{ from: 'checkpoint-1', to: 'synthesis-1', change: '' }],
                layout: { 'checkpoint-1': { x: 0, y: 0 }, 'synthesis-1': { x: 400, y: 0 } },
            }),
        );
        act(() => screen.getByRole('button', { name: 'connection.label Wait | Answer' }).focus());
        expect((await screen.findByRole('tooltip')).textContent).toContain('connection.checkpoint');
    });

    it('is there in the read-only view, and follows the canvas; one out of view is not a hidden stop for Tab', async () => {
        const editor = await mount({ readOnly: true });
        sized(editor);
        expect(screen.getByRole('button', { name: NAME })).toBeTruthy();
        act(() => {
            editor.setCamera({ x: 100, y: 50, z: 1 });
        });
        expect(parseFloat(screen.getByTestId('agent-flow-connection-read-1-synthesis-1').style.left)).toBeCloseTo(410, 0);
        act(() => {
            editor.setCamera({ x: -5000, y: 0, z: 1 });
        });
        expect(screen.queryByRole('button', { name: NAME })).toBeNull();
    });

    // tldraw takes Tab to move between shapes while one is selected, except from a real button.
    it('Tab leaves the button while a step is selected', async () => {
        const user = userEvent.setup();
        const editor = await mount();
        sized(editor);
        await act(async () => {
            // tldraw listens for keys only while it has the focus, which selecting a step gives it.
            editor.focus();
            editor.select(stepShapeId('read-1'));
        });
        const button = screen.getByRole('button', { name: NAME });
        act(() => button.focus());
        await user.tab();
        expect(document.activeElement).not.toBe(button);
        expect(editor.getOnlySelectedShapeId()).toBe(stepShapeId('read-1'));
    });

    it('asking for the explanation selects nothing and moves nothing', async () => {
        const onMove = jest.fn();
        const onSelect = jest.fn();
        const editor = await mount({ onMove, onSelect });
        sized(editor);
        fireEvent.click(screen.getByRole('button', { name: NAME }));
        expect(editor.getSelectedShapeIds()).toEqual([]);
        expect(onMove).not.toHaveBeenCalled();
        expect(onSelect).not.toHaveBeenCalled();
    });
});

describe('a run replayed on its drawn flow, on a live editor (Phase 5.4)', () => {
    it('marks the steps the run reached, the one it went back to, and recedes the rest', async () => {
        const flow: AgentFlow = {
            nodes: [
                { key: 'read-1', kind: 'read', label: 'Read posture', tool: 'get_compliance_posture' },
                { key: 'propose-1', kind: 'propose', label: 'Propose', tool: 'propose_controls' },
                { key: 'read-2', kind: 'read', label: 'Read risks', tool: 'list_risks' },
                { key: 'synthesis-1', kind: 'synthesis', label: 'Answer' },
            ],
            edges: [
                { from: 'read-1', to: 'propose-1' },
                { from: 'propose-1', to: 'read-2' },
                { from: 'read-2', to: 'synthesis-1' },
            ],
        };
        const step = (seq: number, tool: string) => ({
            seq, kind: 'TOOL_CALL', status: 'DONE', tool, subagent: null, delegation: null, inputJson: null,
        });
        const replay = replayOnFlow(flow, [step(1, 'propose_controls'), step(2, 'get_compliance_posture')]);
        let editor: Editor | undefined;
        await act(async () => {
            render(
                <div style={{ width: 800, height: 600 }}>
                    <AgentFlowReplayCanvas flow={flow} replay={replay} onEditorReady={(e) => (editor = e)} />
                </div>,
            );
        });
        if (!editor) throw new Error('the canvas did not finish mounting');
        const props = (key: string) => (editor!.getShape(stepShapeId(key)) as unknown as Shape).props;
        expect(props('propose-1').replay).toBe('reached');
        expect(props('read-1').replay).toBe('deviation');
        expect(props('read-1').replayNote).toBe('replay.noteDeviation 2 | 1');
        expect(props('read-2').replay).toBe('unreached');
        // A synthesis makes no call and is never marked.
        expect(props('synthesis-1').replay).toBe('');
        expect(editor.getInstanceState().isReadonly).toBe(true);
    });
});
