// A tool call to a server of the 2026-07-28 revision that offers the tasks extension (taskShapes.ts), on the task
// channel (taskChannel.ts). The call names the extension among its capabilities, so the server may answer with the
// result or with a task. The client follows a task through a `subscriptions/listen` stream for its id, on which the
// server pushes each state of the task as a `notifications/tasks` carrying the whole task, its result once it
// completed. The client never asks for the task's state in a loop: it sends one `tasks/get` each time the server
// acknowledges a subscription, since a state sent before that acknowledgement reached no stream, as when the task ended
// before the subscription opened or while a dropped stream reconnected, and after a page that loads again resumes the
// task. A stream that ends while the task works is opened again, and a subscription the server refuses, a task the
// server no longer knows and a task past its time to live leave the call's outcome unknown. The visitor's Stop sends
// `tasks/cancel`, as the extension asks in place of `notifications/cancelled`.

import { DEFAULT_REQUEST_TIMEOUT_MSEC, SUBSCRIPTION_ID_META_KEY } from '@modelcontextprotocol/client';
import type { CallToolResult, JSONRPCNotification } from '@modelcontextprotocol/client';
import { TaskChannel } from './taskChannel.ts';
import { createdTask, readTask, taskEnd, taskExpiry } from './taskShapes.ts';
import type { TaskEnd, TaskState, ToolCallParams } from './taskShapes.ts';

// What a call to such a server gives: the tool's result, the end of the task it ran as, or null when the outcome is
// unknown, as for a call silent for 60 seconds.
export type ModernOutcome = { result: CallToolResult } | TaskEnd | null;

// How a subscription ended without the task's end: its stream dropped after the server acknowledged it, or the
// server refused or closed it before that.
type Watched = TaskEnd | 'dropped' | 'refused';

const ACKNOWLEDGED = 'notifications/subscriptions/acknowledged';

function subscriptionOf(notification: JSONRPCNotification): unknown {
  const meta = (notification.params as { _meta?: Record<string, unknown> } | undefined)?._meta;
  return meta?.[SUBSCRIPTION_ID_META_KEY];
}

// One subscription to the task's notifications, open until the task ends, the stream ends or `signal` aborts. Once the
// server acknowledges it, one `tasks/get` reads the state the stream may have missed. A subscription the client closes
// itself is cancelled on the server as well.
async function watchOnce(channel: TaskChannel, taskId: string, signal: AbortSignal): Promise<Watched> {
  const id = channel.newId();
  const closing = new AbortController();
  let resolve: (watched: Watched) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const watched = new Promise<Watched>((settled, failed) => {
    resolve = settled;
    reject = failed;
  });
  let acknowledged = false;
  const ended = (state: TaskState | null) => {
    const end = state?.taskId === taskId ? taskEnd(state) : null;
    if (end) {
      resolve(end);
    }
  };
  const readOnce = () => channel.request('tasks/get', { taskId }, { signal: closing.signal })
    .then((task) => ended(readTask(task)), (error: unknown) => reject(error));
  const onNotification = (notification: JSONRPCNotification) => {
    const subscription = subscriptionOf(notification);
    if (notification.method === ACKNOWLEDGED && subscription === id && !acknowledged) {
      acknowledged = true;
      void readOnce();
    } else if (notification.method === 'notifications/tasks' && (subscription === undefined || subscription === id)) {
      ended(readTask(notification.params));
    }
  };
  const lost = () => resolve(acknowledged ? 'dropped' : 'refused');
  const stopped = () => reject(signal.reason);
  signal.addEventListener('abort', stopped, { once: true });
  let open = true;
  const closed = () => {
    open = false;
    lost();
  };
  channel.request('subscriptions/listen', { notifications: { taskIds: [taskId] } },
    { id, signal: AbortSignal.any([signal, closing.signal]), onNotification, onStreamEnd: closed })
    .then(closed, () => (closing.signal.aborted || signal.aborted ? undefined : closed()));
  try {
    return await watched;
  } finally {
    signal.removeEventListener('abort', stopped);
    closing.abort();
    if (open) {
      channel.notify('notifications/cancelled', { requestId: id }).catch(() => {});
    }
  }
}

// Resolves once the task is past its time to live, after which the server may have forgotten it, or never when it
// keeps the task as long as it likes.
function pastLifetime(task: TaskState, signal: AbortSignal): Promise<'expired'> {
  const expiry = taskExpiry(task);
  return new Promise((resolve) => {
    if (expiry === null) {
      return;
    }
    const timer = setTimeout(() => resolve('expired'), Math.max(0, expiry - Date.now()));
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  });
}

// Follows the task to its end, or null when its outcome cannot be known.
export async function followTask(channel: TaskChannel, task: TaskState, signal: AbortSignal): Promise<TaskEnd | null> {
  const known = taskEnd(task);
  if (known) {
    return known;
  }
  const following = new AbortController();
  const expired = pastLifetime(task, following.signal);
  try {
    for (;;) {
      const watched = await Promise.race([watchOnce(channel, task.taskId, AbortSignal.any([signal, following.signal])),
        expired]);
      if (watched === 'expired' || watched === 'refused') {
        return null;
      }
      if (watched !== 'dropped') {
        return watched;
      }
    }
  } catch {
    signal.throwIfAborted();
    return null;
  } finally {
    following.abort();
  }
}

// Asks the server to cancel the task, once the visitor stopped the answer or the task asked for input. The answer
// changes nothing for the page, which no longer waits.
export function cancelTask(channel: TaskChannel, taskId: string): void {
  channel.request('tasks/cancel', { taskId }).catch(() => {});
}

// The `tools/call` request with a progress token of its own. Each progress notification restarts the client's 60
// seconds, as for any call (mcpToolSource.ts), until the server answers with the result or a task. A call silent for 60
// seconds is cancelled by closing its stream, as the revision asks, and gives null.
async function sendCall(channel: TaskChannel, params: ToolCallParams,
  signal: AbortSignal | undefined): Promise<Record<string, unknown> | null> {
  const token = channel.newId();
  const silence = new AbortController();
  let timer = setTimeout(() => silence.abort(), DEFAULT_REQUEST_TIMEOUT_MSEC);
  const heard = (notification: JSONRPCNotification) => {
    const sent = (notification.params as { progressToken?: unknown } | undefined)?.progressToken;
    if (notification.method === 'notifications/progress' && sent === token) {
      clearTimeout(timer);
      timer = setTimeout(() => silence.abort(), DEFAULT_REQUEST_TIMEOUT_MSEC);
    }
  };
  const meta = { ...params._meta, progressToken: token };
  const stopped = signal ? AbortSignal.any([signal, silence.signal]) : silence.signal;
  try {
    return await channel.request('tools/call', { ...params, _meta: meta }, { signal: stopped, onNotification: heard });
  } catch (error) {
    if (silence.signal.aborted && !signal?.aborted) {
      return null;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export interface ModernCall {
  params: ToolCallParams;
  signal?: AbortSignal;
  onTask?: (taskId: string) => void;
}

// Runs the call. A task the server answers with is reported through `onTask` and followed to its end, and the
// visitor's Stop cancels it.
export async function callOnChannel(channel: TaskChannel, { params, signal, onTask }: ModernCall):
  Promise<ModernOutcome> {
  const answer = await sendCall(channel, params, signal);
  if (!answer) {
    return null;
  }
  const task = createdTask(answer);
  if (!task) {
    return { result: answer as CallToolResult };
  }
  onTask?.(task.taskId);
  return awaitTask(channel, task, signal);
}

// Waits for the end of a task the server holds: one this call started, or one an earlier page started (`resumeTask`).
// A task waiting for input the chat cannot give is cancelled, and so is a task the visitor stopped.
export async function awaitTask(channel: TaskChannel, task: TaskState,
  signal: AbortSignal | undefined): Promise<TaskEnd | null> {
  try {
    const end = await followTask(channel, task, signal ?? new AbortController().signal);
    if (end && 'open' in end && end.open) {
      cancelTask(channel, task.taskId);
    }
    return end;
  } catch (error) {
    if (signal?.aborted) {
      cancelTask(channel, task.taskId);
    }
    throw error;
  }
}
