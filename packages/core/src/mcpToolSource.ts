// The site's tools, read from its own MCP server. The same server is the connector users add in
// Claude or ChatGPT, so one tool catalog serves the in page AI mode and the provider apps. The client
// asks the server which protocol revision it serves: a server of the 2026-07-28 revision, such as a
// Mastra `MCPServer`, answers in it, and a server of the 2025 revisions gets the 2025 handshake.
// A request from the page carries the site's cookies, and a site whose login is a token the page sends
// itself, such as `Authorization: Bearer`, passes `fetch`, which adds it to each request. A site whose
// visitor signs in or out without a new page calls `authorizationChanged`, so a tool list the server
// let the client keep is read again for the new login. A server that ended the session the client holds, as a
// restarted server does, gets a new one: the request it refused is sent once more in that session, and
// the old connection is closed once its requests settle, so its event stream does not stay open.
// A tool call may run for as long as the server works on it: each progress notification the server sends restarts
// the client's 60 second limit, with no total limit. A call that hears nothing for 60 seconds is cancelled on the
// server and reads to the model as interrupted with an unknown outcome, since the tool may have acted. A server that
// runs tools as tasks (MCP Tasks, mcpTasks/) answers a call with a task it keeps, and the client waits for the task's
// result without asking for its state in a loop: through `subscriptions/listen` on a server of the 2026-07-28
// revision (modernTasks.ts), and through `tasks/result` on one of 2025-11-25 (legacyTasks.ts). The client reports the
// task's id through `onTask`, which the conversation keeps, and a page that loads again passes it back as
// `resumeTask`: the client then waits for that task's result and runs nothing again.

import {
  Client, SdkError, SdkErrorCode, SdkHttpError, StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { APPROVAL_TOKEN_META } from './approvalTokenMeta.ts';
import { legacyResult, runsAsTask, startTask } from './mcpTasks/legacyTasks.ts';
import { awaitTask, callOnChannel } from './mcpTasks/modernTasks.ts';
import { TaskChannel } from './mcpTasks/taskChannel.ts';
import { TASKS_EXTENSION } from './mcpTasks/taskShapes.ts';
import type { TaskEnd, TaskState, ToolCallParams } from './mcpTasks/taskShapes.ts';
import { toolResultContent, toolResultText } from './mcpToolResult.ts';
import { toolError } from './toolError.ts';
import type {
  ToolAnnotations, ToolCallOptions, ToolDefinition, ToolListOptions, ToolResultPart, ToolSource,
} from './types.ts';

// The fetch the client sends its requests with, called with the server's address and the request.
export type McpFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface McpToolSourceOptions {
  fetch?: McpFetch;
}

// The status a server of the Streamable HTTP transport answers a request with when it no longer holds its session.
const SESSION_NOT_FOUND = 404;

// A connection to the server, with whether the server gave it a session and the count of its requests
// still running. Once the server ended its session, the connection is closed when that count reaches zero. A server
// of the 2026-07-28 revision that offers tasks gets its tool calls on a task channel of the connection's own.
interface Connection {
  client: Client;
  hasSession: boolean;
  running: number;
  ended: boolean;
  channel?: TaskChannel;
}

// Whether the server refused the request for its session: the connection held one, and the answer was 404.
// The session is read from the connection, since a client already closed by a request made at the same
// time no longer holds its transport.
function sessionEnded(connection: Connection, error: unknown): boolean {
  return error instanceof SdkHttpError && error.status === SESSION_NOT_FOUND && connection.hasSession;
}

// Closing ends the connection's event stream, which a browser on HTTP/1.1 counts among its 6 connections
// to one site. A failure to close a connection the server already forgot leaves nothing for the page to do.
function closeIfDone(connection: Connection): void {
  if (connection.ended && connection.running === 0) {
    connection.client.close().catch(() => {});
    connection.channel?.close().catch(() => {});
  }
}

// Marks the connection whose session the server ended. Requests made at once each see the 404, and the
// first one marks it, so the connection is closed once.
function endConnection(connection: Connection): void {
  if (connection.ended) {
    return;
  }
  connection.ended = true;
  closeIfDone(connection);
}

// The result of a tool call whose answer never came, the words of the React package's kept conversation (#508): the
// tool may have acted, so the model checks before doing it again.
const INTERRUPTED = toolError('This action was interrupted. Its outcome is unknown; check before doing it again.');

// The client asks the server for progress only when a call has a callback for it, so a tool call passes this one.
// The SDK shows the progress nowhere, so neither its token nor its message reaches the model or the visitor.
function heardProgress(): void {}

// The options of a tool call. Each progress notification restarts the call's 60 seconds, and no total limit is set
// (`maxTotalTimeout`), as the owner decided for tools that run 30 minutes or more: the visitor's Stop and the 60
// seconds of silence bound a call.
function callOptions(signal: AbortSignal | undefined) {
  return { signal, onprogress: heardProgress, resetTimeoutOnProgress: true };
}

// The result of the `tools/call` request alone, or null when the server sent no result and no progress for 60
// seconds. The client rejects a call the page's signal aborted with the same code, so a stopped answer is told apart
// by its signal. A handshake that times out before the call is sent stays an error, since the tool never ran.
async function unlessSilent<T>(call: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  try {
    return await call;
  } catch (error) {
    if (!signal?.aborted && error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
      return null;
    }
    throw error;
  }
}

// Whether the server answers tool calls with tasks of the 2026-07-28 revision's extension.
function offersTasks(client: Client): boolean {
  const extensions = client.getServerCapabilities()?.extensions;
  return client.getProtocolEra() === 'modern' && extensions?.[TASKS_EXTENSION] !== undefined;
}

// A task an earlier page started, as known before its first state arrives.
function resumedTask(taskId: string): TaskState {
  return { taskId, status: 'working', createdAt: '', ttlMs: null };
}

// What the client gave for a call: the tool's result or a task's end, or null when the outcome is unknown.
type CallOutcome = TaskEnd | null;

// The call as the source sends it, with what the conversation passed.
interface CallPlan {
  name: string;
  params: ToolCallParams;
  signal?: AbortSignal;
  onTask?: (taskId: string) => void;
  resumeTask?: string;
}

// The hints the server gave the tool, or nothing when it gave none.
function hintsOf(given: ToolAnnotations = {}): ToolAnnotations | undefined {
  const validKeys = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;
  const keys = validKeys.filter((key) => given[key] !== undefined);
  return keys.length > 0 ? Object.fromEntries(keys.map((key) => [key, given[key]])) : undefined;
}

export class McpToolSource implements ToolSource {
  private readonly url: URL | string;
  private readonly clientName: string;
  private readonly fetch: McpFetch | undefined;
  private connection: Promise<Connection> | null = null;
  // How each tool of the last catalog runs as a task on a server of 2025-11-25: `optional`, `required` or neither.
  private readonly taskSupport = new Map<string, string | undefined>();
  // The count of the visitor's sign ins and sign outs the site reported, and the one the last list was read in.
  private authorization = 0;
  private listedFor = 0;

  constructor(url: string | URL, clientName = 'aiconnect', options: McpToolSourceOptions = {}) {
    // A server render has no page address. A relative `url` is kept as given there and fails at the first request,
    // so a component that makes its source as it renders does not fail the render.
    const page = globalThis.location?.href;
    this.url = page || URL.canParse(url) ? new URL(url, page) : url;
    this.clientName = clientName;
    this.fetch = options.fetch;
  }

  // The connection is kept once made. A failed attempt is forgotten, so the next call asks the server again.
  private connected(): Promise<Connection> {
    this.connection ??= this.connect().catch((error: unknown) => {
      this.connection = null;
      throw error;
    });
    return this.connection;
  }

  private async connect(): Promise<Connection> {
    const client = new Client({ name: this.clientName, version: '0.1.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(this.url), { fetch: this.fetch }));
    return { client, hasSession: Boolean(client.transport?.sessionId), running: 0, ended: false };
  }

  // Runs a request on the connection. A request the server refused for its session drops that connection, as the
  // transport asks a client to start a new session then, and runs once more on a new one. Requests made at once
  // that get the same 404 share that new connection. A request whose answer a restart cut gets no 404: it fails
  // at the client's timeout of 60 seconds, and the dropped connection is closed once it has.
  private async request<T>(send: (client: Client) => Promise<T>): Promise<T> {
    return this.requestOn((connection) => send(connection.client));
  }

  private async requestOn<T>(send: (connection: Connection) => Promise<T>): Promise<T> {
    const current = this.connected();
    const connection = await current;
    try {
      return await this.runOn(connection, send);
    } catch (error) {
      if (!sessionEnded(connection, error)) {
        throw error;
      }
      if (this.connection === current) {
        this.connection = null;
      }
      endConnection(connection);
      return this.runOn(await this.connected(), send);
    }
  }

  private async runOn<T>(connection: Connection, send: (connection: Connection) => Promise<T>): Promise<T> {
    connection.running += 1;
    try {
      return await send(connection);
    } finally {
      connection.running -= 1;
      closeIfDone(connection);
    }
  }

  // Says the visitor signed in or out on the site, so the next reading of the catalog asks the server again. A
  // server of the 2026-07-28 revision may give its list a cache lifetime, and the client then answers from its cache
  // without a request. The site's cookie, or the token its own `fetch` adds, is out of the client's sight, so the
  // client would keep the list of the previous login until that lifetime ends. The MCP specification forbids a
  // private entry to serve another authorization, and only the site knows when its login changed.
  authorizationChanged(): void {
    this.authorization += 1;
  }

  // The catalog is read at each question, on the kept connection. The server lists the tools of the caller's level.
  // A server that sets no cache lifetime is asked each time. One that sets a lifetime is answered from the client's
  // cache while it lasts and the login stays the same; the first reading after `authorizationChanged` asks it again
  // and stores the new list. A reading that fails leaves that refresh to the next one. A stopped answer aborts the
  // request for the list. The connection is shared by every call, so its handshake runs on.
  async listTools({ signal }: ToolListOptions = {}): Promise<ToolDefinition[]> {
    const authorization = this.authorization;
    const cacheMode = authorization === this.listedFor ? 'use' : 'refresh';
    const { tools } = await this.request((client) => client.listTools(undefined, { signal, cacheMode }));
    this.listedFor = authorization;
    this.taskSupport.clear();
    for (const tool of tools) {
      this.taskSupport.set(tool.name, (tool as { execution?: { taskSupport?: string } }).execution?.taskSupport);
    }
    return tools.map((tool) => {
      // MCP 2025-06-18 gave tools a title of their own. Servers of earlier revisions have it among the annotations,
      // so that revision has a client read `annotations.title` before it falls back to the name.
      const title = tool.title ?? tool.annotations?.title;
      const annotations = hintsOf(tool.annotations);
      return {
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema,
        ...(title !== undefined && { title }),
        ...(annotations && { annotations }),
      };
    });
  }

  // A call to a server of the 2026-07-28 revision that offers tasks, on the connection's task channel.
  private onChannel(connection: Connection, { params, signal, onTask, resumeTask }: CallPlan): Promise<CallOutcome> {
    const { client } = connection;
    const version = client.getNegotiatedProtocolVersion() ?? '';
    connection.channel ??= new TaskChannel({ url: new URL(this.url), fetch: this.fetch, protocolVersion: version,
      clientName: this.clientName });
    return resumeTask
      ? awaitTask(connection.channel, resumedTask(resumeTask), signal)
      : callOnChannel(connection.channel, { params, signal, onTask });
  }

  // A call a server of 2025-11-25 runs as a task. Only the request that starts the task runs again on a new session,
  // when the server refused it for its own: the wait for the result never starts the tool again.
  private async asLegacyTask({ params, signal, onTask }: CallPlan): Promise<CallOutcome> {
    const started = await this.request(
      (client) => unlessSilent(startTask(client, params, callOptions(signal)), signal),
    );
    if (!started || 'result' in started) {
      return started;
    }
    onTask?.(started.task.taskId);
    return legacyResult((await this.connected()).client, started.task, signal);
  }

  // The call as the server runs it: on the task channel, as a task of 2025-11-25, or as an ordinary call. A task an
  // earlier page started is awaited, and never run again: a server that no longer offers tasks leaves its outcome
  // unknown.
  private async outcome(plan: CallPlan): Promise<CallOutcome> {
    const connection = await this.connected();
    const { client } = connection;
    if (offersTasks(client)) {
      return this.onChannel(connection, plan);
    }
    if (plan.resumeTask) {
      const legacy = client.getServerCapabilities()?.tasks !== undefined;
      return legacy ? legacyResult(client, resumedTask(plan.resumeTask), plan.signal) : null;
    }
    if (runsAsTask(client, this.taskSupport.get(plan.name))) {
      return this.asLegacyTask(plan);
    }
    const result = await this.request((each) => unlessSilent(each.callTool(plan.params, callOptions(plan.signal)),
      plan.signal));
    return result && { result };
  }

  // A stopped answer aborts the call's request, which rejects at once in place of the client's timeout. A server that
  // sends progress keeps the call open for as long as it works, and one silent for 60 seconds ends it with the
  // interrupted result, since the tool may have acted before the client gave up. A task the server runs the call as is
  // reported through `onTask` and awaited until it ends. Every block of the result reaches the model (see
  // mcpToolResult.ts): its images as images when `images` says the model reads them, and as text otherwise. A result
  // marked as an error stays a tool error, in text, and so do a task's failure and its cancellation. A call the
  // visitor's second factor confirmed carries its approval token in `_meta`, for the server to verify before it writes.
  async callTool(name: string, args: Record<string, unknown>,
    { signal, images = false, approvalToken, onTask, resumeTask }: ToolCallOptions = {},
  ): Promise<string | ToolResultPart[]> {
    const meta = approvalToken ? { _meta: { [APPROVAL_TOKEN_META]: approvalToken } } : {};
    const params: ToolCallParams = { name, arguments: args, ...meta };
    const outcome = await this.outcome({ name, params, signal, onTask, resumeTask });
    if (!outcome) {
      return INTERRUPTED;
    }
    if ('error' in outcome) {
      return toolError(outcome.error);
    }
    const { result } = outcome;
    return result.isError ? toolError(toolResultText(result)) : toolResultContent(result, images);
  }
}
