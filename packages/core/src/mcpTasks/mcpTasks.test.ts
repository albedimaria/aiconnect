// A site's tool that its MCP server runs as a task (mcpToolSource.ts, mcpTasks/): the client follows the task to its
// end without asking for its state in a loop, reports the task's id, waits again for a task an earlier page started
// without running the tool again, and cancels the task when the visitor stops. Servers of both revisions answer over
// real HTTP (taskServers.testing.ts).

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { McpToolSource } from '../mcpToolSource.ts';
import { legacyTaskServer, listening, modernTaskServer } from './taskServers.testing.ts';
import type { TaskServer } from './taskServers.testing.ts';

const INTERRUPTED = 'Tool error: This action was interrupted. Its outcome is unknown; check before doing it again.';

type Context = { after: (fn: () => void) => void };

async function sourceOn(server: TaskServer, context: Context): Promise<McpToolSource> {
  const source = new McpToolSource(await listening(server.http, context));
  await source.listTools();
  return source;
}

// Lets the requests in flight reach the server.
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

// Lets the notifications in flight on real HTTP arrive while the client's clock is mocked.
async function arrived(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

for (const [revision, serve] of [['2026-07-28', modernTaskServer], ['2025-11-25', legacyTaskServer]] as const) {
  test(`a ${revision} server runs the tool as a task, which the call follows to its result`, async (t) => {
    const server = serve();
    const source = await sourceOn(server, t);
    const tasks: string[] = [];
    const call = source.callTool('report', {}, { onTask: (taskId) => tasks.push(taskId) });
    const taskId = await server.created;
    await settle();
    server.finish('The report is ready');
    assert.equal(await call, 'The report is ready');
    assert.deepEqual(tasks, [taskId]);
    assert.equal(server.runs(), 1);
  });

  test(`a page that loads again waits for the ${revision} task of the page before and runs nothing again`,
    async (t) => {
      const server = serve();
      const url = await listening(server.http, t);
      const before = new McpToolSource(url);
      await before.listTools();
      const left = new AbortController();
      void before.callTool('report', {}, { signal: left.signal }).catch(() => {});
      const taskId = await server.created;
      const after = new McpToolSource(url);
      const resumed = after.callTool('report', {}, { resumeTask: taskId });
      await settle();
      server.finish('The report is ready');
      assert.equal(await resumed, 'The report is ready');
      assert.equal(server.runs(), 1);
    });

  test(`Stop cancels the ${revision} task on the server`, async (t) => {
    const server = serve();
    const source = await sourceOn(server, t);
    const stop = new AbortController();
    const call = source.callTool('report', {}, { signal: stop.signal });
    const taskId = await server.created;
    await settle();
    stop.abort();
    await assert.rejects(call);
    await settle();
    assert.deepEqual(server.cancels(), [taskId]);
  });

  test(`a ${revision} task that fails reads to the model as a tool error`, async (t) => {
    const server = serve();
    const source = await sourceOn(server, t);
    const call = source.callTool('report', {});
    await server.created;
    await settle();
    server.fail('The archive is offline');
    assert.match(String(await call), /^Tool error: .*The archive is offline/);
  });
}

test('a 2026-07-28 task followed on its subscription costs one tasks/get, read as the server acknowledged it',
  async (t) => {
    const server = modernTaskServer();
    const source = await sourceOn(server, t);
    const call = source.callTool('report', {});
    await server.created;
    await settle();
    await settle();
    server.finish('Done');
    assert.equal(await call, 'Done');
    assert.equal(server.gets(), 1);
  });

test('a dropped subscription opens again and reads the task once more, so a state sent meanwhile is not lost',
  async (t) => {
    const server = modernTaskServer();
    const source = await sourceOn(server, t);
    const call = source.callTool('report', {});
    await server.created;
    await settle();
    server.dropStreams();
    await settle();
    server.finish('Done after the drop');
    assert.equal(await call, 'Done after the drop');
    assert.equal(server.gets(), 2);
  });

test('a server that refuses the subscription leaves the outcome unknown and is asked nothing in a loop', async (t) => {
  const server = modernTaskServer({ refusesListen: true });
  const source = await sourceOn(server, t);
  assert.equal(await source.callTool('report', {}), INTERRUPTED);
  assert.equal(server.gets(), 0);
  assert.equal(server.runs(), 1);
});

test('a task past its time to live with no word from the server leaves the outcome unknown', async (t) => {
  const server = modernTaskServer({ ttlMs: 300 });
  const source = await sourceOn(server, t);
  assert.equal(await source.callTool('report', {}), INTERRUPTED);
  assert.equal(server.runs(), 1);
});

test('a task the server no longer knows leaves the outcome unknown, and the tool does not run again', async (t) => {
  const server = modernTaskServer();
  const source = await sourceOn(server, t);
  assert.equal(await source.callTool('report', {}, { resumeTask: 'task-forgotten' }), INTERRUPTED);
  assert.equal(server.runs(), 0);
});

test('a call to a server that offers tasks keeps the 60 seconds that progress restarts, as any call does',
  async (t) => {
    const server = modernTaskServer({ holdsCalls: true });
    const source = await sourceOn(server, t);
    mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => mock.timers.reset());
    const call = source.callTool('report', {});
    const held = await server.held;
    for (let step = 1; step <= 9; step += 1) {
      mock.timers.tick(20_000);
      held.progress();
      await arrived();
    }
    held.answer('Built after three minutes of progress');
    assert.equal(await call, 'Built after three minutes of progress');
  });

test('a call to a server that offers tasks, silent for 60 seconds, is closed and its outcome unknown', async (t) => {
  const server = modernTaskServer({ holdsCalls: true });
  const source = await sourceOn(server, t);
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const call = source.callTool('report', {});
  const held = await server.held;
  mock.timers.tick(60_000);
  assert.equal(await call, INTERRUPTED);
  await held.closed;
  assert.equal(server.runs(), 1);
});
