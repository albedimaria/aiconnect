// The tool calls a conversation holds with no result: the chat saved the model's answer that asked for them before
// they ran (runRecord.ts), and the page closed, or the answer stopped, before their result came. Such a call may have
// acted on the site's server, so the chat never deletes it and never runs it again. Each one gets a tool result that
// says its outcome is unknown, flagged as a tool error, so the model checks before doing it again, and providers that
// refuse a call without a result, as Anthropic does with a 400, accept the conversation. A call the site's MCP server
// runs as a task it keeps is the exception while the conversation holds the task's id: the next page waits for that
// task's result in place of the interrupted one (`resumableCalls`).

import { toolError } from '@tensorpass/aiconnect';
import type { ChatMessage, ResumedCall, ToolCall } from '@tensorpass/aiconnect';

export const INTERRUPTED_RESULT = toolError(
  'This action was interrupted. Its outcome is unknown; check before doing it again.',
);

export function interruptedResult(call: ToolCall): ChatMessage {
  return { role: 'tool', toolCallId: call.id, name: call.name, content: INTERRUPTED_RESULT };
}

// The ids of the calls that have a result in `messages`.
function answeredIds(messages: ChatMessage[]): Set<string> {
  return new Set(messages.flatMap((message) => (message.role === 'tool' ? [message.toolCallId] : [])));
}

// The messages with an interrupted result after the results of each answer whose calls lack one, except the calls
// whose task the conversation holds (`tasks`, by call id). The results of an answer follow it, so each missing one
// joins them before the next message that is not a tool result.
export function withInterruptedResults(messages: ChatMessage[], tasks?: ReadonlyMap<string, string>): ChatMessage[] {
  const answered = answeredIds(messages);
  for (const id of tasks?.keys() ?? []) {
    answered.add(id);
  }
  const completed: ChatMessage[] = [];
  let missing: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role !== 'tool') {
      completed.push(...missing);
      missing = [];
    }
    completed.push(message);
    if (message.role === 'assistant') {
      missing = (message.toolCalls ?? []).filter((call) => !answered.has(call.id)).map(interruptedResult);
    }
  }
  completed.push(...missing);
  return completed.length === messages.length ? messages : completed;
}

// The calls the conversation holds with no result whose task the conversation keeps (`tasks`, by call id): the run
// that resumes them waits for each task's result.
export function resumableCalls(messages: ChatMessage[], tasks: ReadonlyMap<string, string>): ResumedCall[] {
  const answered = answeredIds(messages);
  return messages.flatMap((message) => (message.role === 'assistant' ? message.toolCalls ?? [] : []))
    .filter((call) => !answered.has(call.id) && tasks.has(call.id))
    .map((call) => ({ call, taskId: tasks.get(call.id)! }));
}
