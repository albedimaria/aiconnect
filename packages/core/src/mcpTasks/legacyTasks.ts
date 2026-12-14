// A tool call to a server of the 2025-11-25 revision that runs tools as tasks (taskShapes.ts): the server says so in
// its `tasks.requests.tools.call` capability, and each tool whether it may (`optional`) or must (`required`) run as one
// in `execution.taskSupport`. The client asks for a task with the call's `task` field, and the server answers with the
// task in place of the result. The result then comes through `tasks/result`, one request the server answers once the
// task ended, so the client never asks for the task's state in a loop. That request is not bound by the client's 60
// seconds, since the task works on with no word sent: it lasts as long as the server keeps the task. A task the
// server keeps with no time to live is awaited until the visitor stops the answer. The visitor's Stop sends
// `tasks/cancel`.

import { ProtocolError } from '@modelcontextprotocol/client';
import type { CallToolResult, Client, RequestOptions, StandardSchemaV1 } from '@modelcontextprotocol/client';
import { createdLegacyTask, taskExpiry } from './taskShapes.ts';
import type { TaskEnd, TaskState, ToolCallParams } from './taskShapes.ts';

// The longest delay a timer of the browser or Node takes, about 24.8 days. A task kept with no time to live is
// awaited that long, which the visitor's Stop or the page's end comes well before.
const LONGEST_WAIT_MS = 2_147_483_647;

// A result the client takes as the server sent it, the task or the tool's own result, which the functions of
// taskShapes.ts then read.
const ANY_RESULT: StandardSchemaV1<unknown, Record<string, unknown>> = {
  '~standard': {
    version: 1,
    vendor: 'aiconnect',
    validate: (value) => (typeof value === 'object' && value !== null
      ? { value: value as Record<string, unknown> }
      : { issues: [{ message: 'Expected an object' }] }),
  },
};

// Whether the server runs `tool` as a task when the client asks: its capability, and the tool's own support.
export function runsAsTask(client: Client, support: string | undefined): boolean {
  const tasks = client.getServerCapabilities()?.tasks as { requests?: { tools?: { call?: unknown } } } | undefined;
  return tasks?.requests?.tools?.call !== undefined && (support === 'optional' || support === 'required');
}

// The wait for the task's result: until the server may forget the task.
function waitFor(task: TaskState): number {
  const expiry = taskExpiry(task);
  return expiry === null ? LONGEST_WAIT_MS : Math.min(LONGEST_WAIT_MS, Math.max(0, expiry - Date.now()));
}

function cancel(client: Client, taskId: string): void {
  client.request({ method: 'tasks/cancel', params: { taskId } }, ANY_RESULT).catch(() => {});
}

// The result of the task, or the words of a task that failed: the server answers `tasks/result` with the JSON-RPC error
// of the request the task ran. A wait that ends with no answer, as when the server forgot the task or lost the session
// it belonged to, leaves the outcome unknown (null), since the task may have acted. A stopped answer cancels the task.
export async function legacyResult(client: Client, task: TaskState,
  signal: AbortSignal | undefined): Promise<TaskEnd | null> {
  try {
    const options: RequestOptions = { signal, timeout: waitFor(task) };
    const result = await client.request({ method: 'tasks/result', params: { taskId: task.taskId } }, ANY_RESULT,
      options);
    return { result: result as CallToolResult };
  } catch (error) {
    if (signal?.aborted) {
      cancel(client, task.taskId);
      throw error;
    }
    return error instanceof ProtocolError ? { error: error.message } : null;
  }
}

// Sends the call with a request for a task. The server answers with the task, or with the result at once.
export async function startTask(client: Client, params: ToolCallParams,
  options: RequestOptions): Promise<{ task: TaskState } | { result: CallToolResult }> {
  const answer = await client.request({ method: 'tools/call', params: { ...params, task: {} } }, ANY_RESULT, options);
  const task = createdLegacyTask(answer);
  return task ? { task } : { result: answer as CallToolResult };
}
