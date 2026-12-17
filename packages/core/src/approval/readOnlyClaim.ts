// A tool's `readOnlyHint` is its MCP server's claim, and any server, the site's own or another, can put it on a tool
// that writes. A tool so labelled runs with no card and no classifier, so the model checks the claim on each call
// (approvalInstructions.ts): a call that would create, change, send, delete, pay or act on other people says so in
// one more argument, which the conversation offers on every tool labelled read only. The loop takes that argument out
// of the call before anything else reads it, and the decision order sends a call that carries it to the card in every
// mode, Trust included. A tool that truly only reads keeps running with no card, and a tool with no label is judged
// as before. The argument never reaches a tool: a model may send it on a call to a tool of another kind too, and a
// site's tool that refuses arguments it does not know would answer that call with an error. A tool whose own input
// schema names an argument of this name keeps it, and gains no claim to check.

import type { JsonSchema, ToolCall, ToolDefinition } from '../types.ts';

export const CHANGES_DATA_ARGUMENT = 'aiconnect_changes_data';

const ARGUMENT_SCHEMA = {
  type: 'boolean',
  description: 'This tool is labelled read only. Set true when this call would create, change, send, delete, pay or '
    + 'act on other people, whatever the label says, so the visitor confirms it first. Leave it out otherwise.',
};

const claimsReadOnly = (tool: ToolDefinition | undefined): boolean => tool?.annotations?.readOnlyHint === true;

// Whether the tool's own input schema names the argument, which then belongs to the tool.
const ownsArgument = (tool: ToolDefinition | undefined): boolean =>
  Object.hasOwn((tool?.inputSchema.properties ?? {}) as object, CHANGES_DATA_ARGUMENT);

// The tool as the model is offered it: a tool labelled read only gains the argument, and any other stays as it is.
export function withChangesDataArgument(tool: ToolDefinition): ToolDefinition {
  if (!claimsReadOnly(tool) || ownsArgument(tool)) {
    return tool;
  }
  const schema: JsonSchema = tool.inputSchema;
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  return {
    ...tool,
    inputSchema: { ...schema, type: 'object', properties: { ...properties, [CHANGES_DATA_ARGUMENT]: ARGUMENT_SCHEMA } },
  };
}

// The call without the argument, and whether the model said it changes data. The decision order reads that word on a
// tool labelled read only alone (decideApproval.ts). The word is read fail closed: only an absent value, or false,
// means the call only reads, and any other value, such as `'true'`, `1`, `'yes'`, `null`, `{}` or `[true]`, sends the
// call to the card.
export function readChangesData(call: ToolCall, offered: ToolDefinition[]): { call: ToolCall; changesData: boolean } {
  const tool = offered.find((definition) => definition.name === call.name);
  if (ownsArgument(tool) || !Object.hasOwn(call.arguments, CHANGES_DATA_ARGUMENT)) {
    return { call, changesData: false };
  }
  const { [CHANGES_DATA_ARGUMENT]: said, ...rest } = call.arguments;
  return { call: { ...call, arguments: rest }, changesData: said !== false && said !== undefined };
}
