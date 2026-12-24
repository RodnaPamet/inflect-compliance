/**
 * Agent memory, Step 7: what a Managed Agents run saw, read from its session's
 * history for remember (`src/lib/agentic/managed-agents/remember-material.ts`).
 */
import { rememberConversationFromSession } from '@/lib/agentic/managed-agents/remember-material';
import { buildRememberMaterial } from '@/lib/agentic/memory/remember-rules';

const text = (t: string) => [{ type: 'text', text: t }];

describe('rememberConversationFromSession', () => {
    it('reads the opening, every result Inflect answered with, and the final turn', () => {
        const read = rememberConversationFromSession([
            { type: 'user.message', content: text('Review the open risks.') },
            { type: 'agent.message', content: text('Reading them.') },
            { type: 'agent.custom_tool_use' },
            { type: 'span.model_request_end' },
            { type: 'user.custom_tool_result', is_error: false, content: text('{"risks":[1]}') },
            { type: 'agent.message', content: text('One risk is open.') },
            { type: 'agent.message', content: text('It is high.') },
            { type: 'session.status_idle' },
        ]);
        expect(read.messages[0]).toEqual({ role: 'user', content: 'Review the open risks.' });
        expect(read.messages).toHaveLength(2);
        expect(read.finalText).toBe('One risk is open.\nIt is high.');
        const material = buildRememberMaterial(read);
        expect(material.results).toBe(1);
        expect(material.text).toContain('{"risks":[1]}');
        expect(material.text).toContain('Review the open risks.');
        // An intermediate turn's text is not the answer.
        expect(material.text).not.toContain('Reading them.');
    });

    it('leaves out a result answered as an error, and reads only the FIRST user message as the task', () => {
        const read = rememberConversationFromSession([
            { type: 'user.message', content: text('The task.') },
            { type: 'user.custom_tool_result', is_error: true, content: text('This tool is not available.') },
            { type: 'user.message', content: text('A later message.') },
            { type: 'agent.message', content: text('Done.') },
        ]);
        expect(read.messages).toEqual([{ role: 'user', content: 'The task.' }]);
        expect(read.finalText).toBe('Done.');
    });

    it('leaves out what recall_memory returned, by the call it answers', () => {
        const read = rememberConversationFromSession([
            { type: 'user.message', content: text('Task.') },
            { type: 'agent.custom_tool_use', id: 'c-recall', name: 'recall_memory' },
            { type: 'agent.custom_tool_use', id: 'c-risks', name: 'list_risks' },
            { type: 'user.custom_tool_result', custom_tool_use_id: 'c-recall', is_error: false, content: text('an old memory') },
            { type: 'user.custom_tool_result', custom_tool_use_id: 'c-risks', is_error: false, content: text('two risks') },
            { type: 'agent.message', content: text('Done.') },
        ]);
        const material = buildRememberMaterial(read);
        expect(material.results).toBe(1);
        expect(material.text).toContain('two risks');
        expect(material.text).not.toContain('an old memory');
    });

    it('a session whose last event is a tool result has no answer', () => {
        const read = rememberConversationFromSession([
            { type: 'user.message', content: text('Task.') },
            { type: 'agent.message', content: text('Calling.') },
            { type: 'user.custom_tool_result', is_error: false, content: text('rows') },
        ]);
        expect(read.finalText).toBe('');
    });

    it('an empty history is nothing to read', () => {
        const read = rememberConversationFromSession([]);
        expect(buildRememberMaterial(read).empty).toBe(true);
    });
});
