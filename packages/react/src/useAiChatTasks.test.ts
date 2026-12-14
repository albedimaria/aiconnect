// A call the site's MCP server runs as a task, read from `useAiChat` on the stand-ins of React (chatHook.testing.ts):
// the conversation keeps the task's id with the call while it runs, and a page that loads again waits for that task's
// result, continues the turn with the model's answer and runs the tool no second time.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  ChatRequest, ChatResponse, ProviderSession, ToolCall, ToolCallOptions, ToolSource,
} from '@tensorpass/aiconnect';
import { conversationKey } from './savedConversation.ts';
import type { ChatTurn, UseAiChatOptions } from './useAiChat.ts';
import { answer, cells, connect, runCleanups, useAiChat } from './chatHook.testing.ts';

const SYSTEM = 'You build reports.';
const KEY = conversationKey({ variant: 'hook', system: SYSTEM });
const REPORT: ToolCall = { id: 'r1', name: 'report', arguments: { year: 2026 } };

const asking = (calls: ToolCall[]): ChatResponse => (
  { message: { role: 'assistant', content: 'Building.', toolCalls: calls }, finishReason: 'toolCalls', model: 'm' });

// A page's tab, whose sessionStorage the test reads and writes in the map it returns.
function openTab(t: { after: (cleanup: () => void) => void }): Map<string, string> {
  const values = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  Object.assign(globalThis, { window: { sessionStorage, addEventListener() {}, removeEventListener() {} } });
  t.after(() => {
    runCleanups();
    Reflect.deleteProperty(globalThis, 'window');
  });
  return values;
}

// Starts a render of the hook from its first cell, as React does once its state changed.
function nextRender(): void {
  runCleanups();
  cells.cursor = 0;
  cells.effects = [];
}

// Renders the hook again and runs the effects of that render.
function useRenderedChat(options: UseAiChatOptions) {
  nextRender();
  const chat = useAiChat(options);
  for (const effect of cells.effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') {
      cells.cleanups.push(cleanup as () => void);
    }
  }
  return chat;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function session(...answers: ((request: ChatRequest) => ChatResponse)[]) {
  const requests: ChatRequest[] = [];
  const played: ProviderSession = { providerId: 'aiwallet', model: 'm', chat: async (request) => {
    requests.push(request);
    return answers[requests.length - 1](request);
  } };
  return { session: played, requests };
}

function source(callTool: ToolSource['callTool']): ToolSource {
  return { listTools: async () => [{ name: 'report', description: 'Build the report', inputSchema: {} }], callTool };
}

interface Kept {
  tasks?: Record<string, string>;
  exchanges: { role: string; toolCallId?: string }[][];
}

test('a page that loads while a call runs as a task waits for that task and runs the tool once', async (t) => {
  const tab = openTab(t);
  const first = session(() => asking([REPORT]));
  const started: string[] = [];
  const running = source((_name, _args, options: ToolCallOptions = {}) => {
    started.push(String(options.resumeTask ?? 'run'));
    options.onTask?.('task-7');
    return new Promise(() => {});
  });
  connect(first.session);
  const page = useRenderedChat({ system: SYSTEM, tools: running });
  await settle();
  void page.send('Build the yearly report');
  await settle();
  const left = tab.get(KEY)!;
  const kept = JSON.parse(left) as Kept;
  assert.deepEqual(kept.tasks, { r1: 'task-7' });
  assert.equal(kept.exchanges.flat().some(({ role }) => role === 'tool'), false, 'the call waits for its task');

  const second = session((request) => answer(request, 'Here is the yearly report.'));
  const resumed: string[] = [];
  const waiting = source(async (_name, _args, options: ToolCallOptions = {}) => {
    resumed.push(String(options.resumeTask ?? 'run'));
    return 'Report: 12 pages';
  });
  connect(second.session);
  tab.set(KEY, left);
  useRenderedChat({ system: SYSTEM, tools: waiting });
  await settle();
  useRenderedChat({ system: SYSTEM, tools: waiting });
  await settle();
  await settle();
  assert.deepEqual(started, ['run']);
  assert.deepEqual(resumed, ['task-7']);
  const read = second.requests[0].messages.filter(({ role }) => role === 'tool').map(({ content }) => content);
  assert.deepEqual(read.map(String).map((text) => text.includes('Report: 12 pages')), [true]);
  const turns = cells.values[5] as ChatTurn[];
  assert.equal(turns.at(-1)?.answer.endsWith('Here is the yearly report.'), true);
  assert.equal(turns.at(-1)?.tools[0].result, 'Report: 12 pages');
  assert.equal((JSON.parse(tab.get(KEY)!) as Kept).tasks, undefined);
});

test('a page with no tools gives a call left running as a task the interrupted result', async (t) => {
  const tab = openTab(t);
  tab.set(KEY, JSON.stringify({
    format: 2, account: null, open: false, tasks: { r1: 'task-7' },
    turns: [{ question: 'Build the yearly report', answer: 'Building.', tools: [], stopped: true }],
    exchanges: [[
      { role: 'user', content: 'Build the yearly report' },
      { role: 'assistant', content: 'Building.', toolCalls: [REPORT] },
    ]],
  }));
  const later = session((request) => answer(request, 'I cannot tell yet.'));
  connect(later.session);
  const chat = useRenderedChat({ system: SYSTEM });
  await settle();
  useRenderedChat({ system: SYSTEM });
  await settle();
  await chat.send('Is it ready?');
  const read = later.requests[0].messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content));
  assert.equal(read.length, 1);
  assert.match(read[0], /interrupted/);
});
