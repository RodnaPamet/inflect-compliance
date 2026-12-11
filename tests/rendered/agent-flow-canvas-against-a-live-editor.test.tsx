/**
 * The agent-flow canvas on a REAL tldraw editor (Phase 3,
 * docs/ai-architecture/langflow.md).
 *
 * The canvas owns geometry and nothing else, so what is read is the store and
 * the two callbacks: one shape per step and one dashed arrow per connection, a
 * move reported as a layout change and as nothing more, a step that cannot be
 * deleted from the canvas, and a read-only diff view.
 */
import { installTldrawJsdomShims } from '../helpers/tldraw-jsdom';

installTldrawJsdomShims();

jest.mock('next-intl', () => ({
    useTranslations: () => (key: string) => key,
    useLocale: () => 'en',
}));

import type * as React from 'react';
import { act, render } from '@testing-library/react';
import type { Editor } from 'tldraw';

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
        expect(onMove).toHaveBeenCalledWith('read-1', { x: 120, y: 60 });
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
        expect(props('read-1').replayNote).toBe('replay.noteDeviation');
        expect(props('read-2').replay).toBe('unreached');
        // A synthesis makes no call and is never marked.
        expect(props('synthesis-1').replay).toBe('');
        expect(editor.getInstanceState().isReadonly).toBe(true);
    });
});
