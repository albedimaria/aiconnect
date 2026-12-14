// The conversation loop and the calls a site's server runs as tasks (toolLoop.ts): the loop reports a call's task
// through `onToolTask`, and a run given `resumedCalls` waits for each task's result, adds it after its call and asks
// the model, without the tool running again.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runConversation } from './toolLoop.ts';
import type {
  AssistantMessage, ChatMessage, ChatRequest, ProviderSession, ToolCallOptions, ToolSource,
} from './types.ts';

const REPORT = { name: 'report', description: 'Build the yearly report', inputSchema: { type: 'object' } };

// A session that gives its answers in turn, then 'Done.', and keeps every request.
function sessionAnswering(...answers: AssistantMessage[]) {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'p',
    model: 'm',
    chat: async (request) => {
      requests.push(request);
      const message: AssistantMessage = answers[requests.length - 1] ?? { role: 'assistant', content: 'Done.' };
      return { message, finishReason: message.toolCalls?.length ? 'toolCalls' : 'stop', model: 'm' };
    },
  };
  return { session, requests };
}

// A source whose tool runs as a task: a call reports the task, and a resumed one gives the task's result.
function taskSource() {
  const calls: ToolCallOptions[] = [];
  const tools: ToolSource = {
    listTools: async () => [REPORT],
    callTool: async (_name, _args, options = {}) => {
      calls.push(options);
      if (options.resumeTask) {
        return `Result of ${options.resumeTask}`;
      }
      options.onTask?.('task-1');
      return 'Built';
    },
  };
  return { tools, calls };
}

test('a call the server runs as a task reaches onToolTask with the task id', async () => {
  const { tools } = taskSource();
  const call = { id: 'c1', name: 'report', arguments: {} };
  const { session } = sessionAnswering({ role: 'assistant', content: '', toolCalls: [call] });
  const tasks: [string, string][] = [];
  await runConversation({ session, tools, messages: [{ role: 'user', content: 'The report?' }],
    onToolTask: (each, taskId) => tasks.push([each.id, taskId]) });
  assert.deepEqual(tasks, [['c1', 'task-1']]);
});

test('a resumed call waits for its task, joins the conversation after its call and runs nothing again', async () => {
  const { tools, calls } = taskSource();
  const call = { id: 'c1', name: 'report', arguments: {} };
  const kept: ChatMessage[] = [
    { role: 'user', content: 'The report?' }, { role: 'assistant', content: '', toolCalls: [call] },
  ];
  const { session, requests } = sessionAnswering({ role: 'assistant', content: 'Here it is.' });
  const added = await runConversation({ session, tools, messages: kept, resumedCalls: [{ call, taskId: 'task-9' }] });
  assert.deepEqual(calls.map(({ resumeTask }) => resumeTask), ['task-9']);
  assert.deepEqual(added.map(({ role, content }) => [role, content]), [
    ['tool', 'Result of task-9'], ['assistant', 'Here it is.'],
  ]);
  const read = requests[0].messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content));
  assert.equal(read.length, 1);
  assert.match(read[0], /Result of task-9/);
});
