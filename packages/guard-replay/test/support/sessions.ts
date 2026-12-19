/** Invented sessions in the form in which Claude Code and Codex save them. */
export const claudeCall = (call: {
  readonly id: string;
  readonly at: string;
  readonly command?: string;
  readonly description?: string;
  readonly tool?: string;
  readonly input?: Record<string, unknown>;
  readonly cwd?: string;
  readonly type?: string;
}) =>
  JSON.stringify({
    type: call.type ?? "assistant",
    uuid: `row-${call.id}`,
    timestamp: call.at,
    cwd: call.cwd ?? "/Users/sam/shop",
    sessionId: "session-1",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "I'll run this." },
        {
          type: "tool_use",
          id: call.id,
          name: call.tool ?? "Bash",
          input: call.input ?? {
            command: call.command,
            description: call.description ?? "Run it",
          },
        },
      ],
    },
  });

export const codexCall = (call: {
  readonly id: string;
  readonly at: string;
  readonly command: ReadonlyArray<string>;
  readonly cwd?: string;
}) =>
  JSON.stringify({
    timestamp: call.at,
    type: "event_msg",
    payload: {
      type: "item_completed",
      item: {
        type: "CommandExecution",
        id: call.id,
        command: call.command,
        cwd: call.cwd ?? "/Users/sam/shop",
        exit_code: 0,
      },
    },
  });
