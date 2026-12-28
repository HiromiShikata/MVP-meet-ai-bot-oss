export const resolveChatMessageOption = (input: {
  chatMessageFilePath: string | null;
  recordingEnabled: boolean;
  readTextFile: (filePath: string) => string;
}):
  | { kind: 'ok'; chatMessage: string | null }
  | { kind: 'error'; message: string } => {
  if (input.chatMessageFilePath === null) {
    return { kind: 'ok', chatMessage: null };
  }
  if (!input.recordingEnabled) {
    return {
      kind: 'error',
      message: '--chat-message-file requires --record',
    };
  }
  let content: string;
  try {
    content = input.readTextFile(input.chatMessageFilePath);
  } catch (error) {
    return {
      kind: 'error',
      message: `Could not read ${input.chatMessageFilePath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const chatMessage = content.replace(/(?:\r\n|\n)+$/, '');
  if (chatMessage.length === 0) {
    return { kind: 'error', message: `${input.chatMessageFilePath} is empty` };
  }
  return { kind: 'ok', chatMessage };
};
