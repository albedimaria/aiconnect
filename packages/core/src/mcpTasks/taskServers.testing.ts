// Local MCP servers whose tool `report` runs as a task, for the tests of mcpTasks/. The task ends when the test says:
// `finish` completes it with its text, `fail` ends it with a JSON-RPC error. Each server counts the tool's runs, so a
// test sees that waiting for a task never runs the tool again.
//
// The server of the 2026-07-28 revision answers its handshake and its catalog through the MCP server library, which
// has no tasks yet, and serves the tasks extension itself: `tools/call` from a client that names the extension creates
// a task, `tasks/get` and `tasks/cancel` read and cancel it, and `subscriptions/listen` opens an event stream that
// acknowledges the task ids it follows and carries each later state of those tasks as `notifications/tasks`. The
// server of the 2025-11-25 revision is the SDK's own, with its task store: it answers `tasks/result` once the task
// ended. It keeps no session, so a page that loads again reaches the tasks of the page before.

import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { InMemoryTaskStore } from '@modelcontextprotocol/sdk/experimental/tasks/stores/in-memory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMcpHandler, McpServer as ModernMcpServer } from '@modelcontextprotocol/server';
import { TASKS_EXTENSION } from './taskShapes.ts';

const SUBSCRIPTION_ID = 'io.modelcontextprotocol/subscriptionId';
const CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';

// What a test does with a task server and reads from it.
export interface TaskServer {
  http: Server;
  // Resolves with the id of the first task the server created.
  created: Promise<string>;
  finish: (text: string) => void;
  fail: (message: string) => void;
  runs: () => number;
  // The `tasks/get` requests the server answered, and the task ids it was asked to cancel.
  gets: () => number;
  cancels: () => string[];
  // Ends every open subscription stream, as a network that drops does.
  dropStreams: () => void;
}

// A call the server of 2026-07-28 holds open on its event stream in place of creating a task (`holdsCalls`): the test
// sends progress on it, answers it with the result, or sees the client close it.
export interface HeldCall {
  progress: () => void;
  answer: (text: string) => void;
  closed: Promise<void>;
}

export interface ModernServerOptions {
  // The task's time to live, null for as long as the server likes.
  ttlMs?: number | null;
  // A server that refuses every subscription.
  refusesListen?: boolean;
  // A server that answers calls on their event stream, as for a tool it runs at once, with no task.
  holdsCalls?: boolean;
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

interface ModernTask {
  taskId: string;
  status: 'working' | 'completed' | 'failed' | 'cancelled';
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
}

interface Subscription {
  id: string | number;
  taskIds: string[];
  response: ServerResponse;
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString();
}

function answerJson(response: ServerResponse, id: string | number | undefined, result: Record<string, unknown>): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}

function answerError(response: ServerResponse, id: string | number | undefined, message: string): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32_600, message } }));
}

function sendEvent(response: ServerResponse, message: Record<string, unknown>): void {
  response.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
}

// The request again as the library's handler reads it, its body already read.
function replayed(request: IncomingMessage, body: string): IncomingMessage {
  const stream = Readable.from([Buffer.from(body)]);
  return Object.assign(stream, { method: request.method, url: request.url, headers: request.headers }) as never;
}

function namesExtension(params: Record<string, unknown> | undefined): boolean {
  const meta = params?._meta as Record<string, { extensions?: Record<string, unknown> }> | undefined;
  return meta?.[CLIENT_CAPABILITIES]?.extensions?.[TASKS_EXTENSION] !== undefined;
}

interface Resolvers<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function resolvers<T>(): Resolvers<T> {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

// The held call's notifications and answer, on its event stream.
function heldCall(request: JsonRpcRequest, response: ServerResponse): HeldCall {
  const token = (request.params?._meta as { progressToken?: unknown } | undefined)?.progressToken;
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const closed = resolvers<void>();
  response.on('close', () => closed.resolve());
  let step = 0;
  return {
    progress: () => {
      step += 1;
      sendEvent(response, { jsonrpc: '2.0', method: 'notifications/progress',
        params: { progressToken: token, progress: step, total: 9 } });
    },
    answer: (text) => {
      sendEvent(response, { jsonrpc: '2.0', id: request.id,
        result: { resultType: 'complete', content: [{ type: 'text', text }] } });
      response.end();
    },
    closed: closed.promise,
  };
}

// The tasks extension as the server of 2026-07-28 serves it: its tasks, the subscriptions that follow them, and what
// the test counts.
class ExtensionTasks {
  readonly tasks = new Map<string, ModernTask>();
  readonly subscriptions = new Set<Subscription>();
  readonly created = resolvers<string>();
  readonly held = resolvers<HeldCall>();
  readonly counts = { runs: 0, gets: 0, cancels: [] as string[] };
  private readonly options: Required<ModernServerOptions>;

  constructor(options: Required<ModernServerOptions>) {
    this.options = options;
  }

  private publish(task: ModernTask): void {
    for (const subscription of this.subscriptions) {
      if (subscription.taskIds.includes(task.taskId)) {
        sendEvent(subscription.response, { jsonrpc: '2.0', method: 'notifications/tasks',
          params: { ...task, _meta: { [SUBSCRIPTION_ID]: subscription.id } } });
      }
    }
  }

  // Ends every task that works with `change`, and tells their subscriptions.
  end(change: Partial<ModernTask>): void {
    for (const task of this.tasks.values()) {
      if (task.status === 'working') {
        Object.assign(task, change, { lastUpdatedAt: new Date().toISOString() });
        this.publish(task);
      }
    }
  }

  listen(request: JsonRpcRequest, response: ServerResponse): void {
    if (this.options.refusesListen) {
      answerError(response, request.id, 'This server holds no subscriptions');
      return;
    }
    const asked = (request.params?.notifications as { taskIds?: string[] } | undefined)?.taskIds ?? [];
    const taskIds = asked.filter((taskId) => this.tasks.has(taskId));
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const subscription: Subscription = { id: request.id!, taskIds, response };
    this.subscriptions.add(subscription);
    response.on('close', () => this.subscriptions.delete(subscription));
    sendEvent(response, { jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged',
      params: { _meta: { [SUBSCRIPTION_ID]: request.id }, notifications: { taskIds } } });
  }

  call(request: JsonRpcRequest, response: ServerResponse): void {
    this.counts.runs += 1;
    if (this.options.holdsCalls) {
      this.held.resolve(heldCall(request, response));
      return;
    }
    const now = new Date().toISOString();
    const task: ModernTask = { taskId: `task-${this.counts.runs}`, status: 'working', createdAt: now,
      lastUpdatedAt: now, ttlMs: this.options.ttlMs };
    this.tasks.set(task.taskId, task);
    this.created.resolve(task.taskId);
    answerJson(response, request.id, { resultType: 'task', ...task });
  }

  // `tasks/get` and `tasks/cancel`.
  aboutTask(request: JsonRpcRequest, response: ServerResponse): void {
    const task = this.tasks.get(String(request.params?.taskId));
    if (!task) {
      answerError(response, request.id, 'No such task');
    } else if (request.method === 'tasks/get') {
      this.counts.gets += 1;
      answerJson(response, request.id, { resultType: 'complete', ...task });
    } else {
      this.counts.cancels.push(task.taskId);
      if (task.status === 'working') {
        Object.assign(task, { status: 'cancelled', lastUpdatedAt: new Date().toISOString() });
        this.publish(task);
      }
      answerJson(response, request.id, { resultType: 'complete' });
    }
  }

  dropStreams(): void {
    for (const subscription of this.subscriptions) {
      subscription.response.destroy();
    }
  }
}

// The handshake and the catalog, through the MCP server library, with the extension among the capabilities.
function libraryHandler(counts: ExtensionTasks['counts']) {
  return toNodeHandler(createMcpHandler(() => {
    const server = new ModernMcpServer({ name: 'reports', version: '1.0.0' },
      { capabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
    server.registerTool('report', { description: 'Build the yearly report' }, () => {
      counts.runs += 1;
      return { content: [{ type: 'text' as const, text: 'Built at once' }] };
    });
    return server;
  }));
}

// A server of the 2026-07-28 revision whose tool `report` runs as a task for a client that names the extension.
export function modernTaskServer({ ttlMs = null, refusesListen = false, holdsCalls = false }: ModernServerOptions = {}):
  TaskServer & { held: Promise<HeldCall> } {
  const book = new ExtensionTasks({ ttlMs, refusesListen, holdsCalls });
  const library = libraryHandler(book.counts);
  const http = createServer(async (request, response) => {
    const body = await bodyOf(request);
    const message = body ? JSON.parse(body) as JsonRpcRequest : undefined;
    if (message?.method === 'tools/call' && namesExtension(message.params)) {
      book.call(message, response);
    } else if (message?.method === 'tasks/get' || message?.method === 'tasks/cancel') {
      book.aboutTask(message, response);
    } else if (message?.method === 'subscriptions/listen') {
      book.listen(message, response);
    } else if (message && message.id === undefined && String(message.method).startsWith('notifications/')) {
      response.writeHead(202).end();
    } else {
      await library(replayed(request, body), response);
    }
  });
  const { counts } = book;
  return {
    http, created: book.created.promise, held: book.held.promise, runs: () => counts.runs, gets: () => counts.gets,
    cancels: () => counts.cancels,
    finish: (text) => book.end({ status: 'completed', result: { content: [{ type: 'text', text }], isError: false } }),
    fail: (message) => book.end({ status: 'failed', error: { code: -32_603, message } }),
    dropStreams: () => book.dropStreams(),
  };
}

// A server of the 2025-11-25 revision, the SDK's own with a task store shared by every request, whose tool `report`
// may run as a task.
export function legacyTaskServer(): TaskServer {
  const store = new InMemoryTaskStore();
  const created = resolvers<string>();
  const counts = { runs: 0 };
  const answer = async (request: Request): Promise<Response> => {
    if (request.method === 'GET') {
      return new Response(null, { status: 405 });
    }
    const server = new McpServer({ name: 'reports', version: '1.0.0' }, {
      capabilities: { tasks: { requests: { tools: { call: {} } }, cancel: {}, list: {} } }, taskStore: store,
    });
    server.experimental.tasks.registerToolTask('report', {
      description: 'Build the yearly report', execution: { taskSupport: 'optional' },
    }, {
      createTask: async (extra) => {
        counts.runs += 1;
        const task = await extra.taskStore.createTask({ ttl: null });
        created.resolve(task.taskId);
        return { task };
      },
      getTask: (extra) => extra.taskStore.getTask(extra.taskId),
      getTaskResult: (extra) => extra.taskStore.getTaskResult(extra.taskId) as never,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    return transport.handleRequest(request);
  };
  const working = () => store.getAllTasks().filter((task) => task.status === 'working');
  return {
    http: createServer(toNodeHandler({ fetch: answer })),
    created: created.promise,
    runs: () => counts.runs,
    gets: () => 0,
    cancels: () => store.getAllTasks().filter((task) => task.status === 'cancelled').map((task) => task.taskId),
    finish: (text) => {
      for (const task of working()) {
        void store.storeTaskResult(task.taskId, 'completed', { content: [{ type: 'text', text }] });
      }
    },
    fail: (message) => {
      for (const task of working()) {
        const result = { content: [{ type: 'text', text: message }], isError: true };
        void store.storeTaskResult(task.taskId, 'failed', result);
      }
    },
    dropStreams: () => {},
  };
}

// The server's address once it listens. The test closes it as it ends.
export async function listening(http: Server, context: { after: (fn: () => void) => void }): Promise<string> {
  http.listen(0, '127.0.0.1');
  context.after(() => {
    http.closeAllConnections();
    http.close();
  });
  await once(http, 'listening');
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
}
