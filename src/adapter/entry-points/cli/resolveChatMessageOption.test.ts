import { resolveChatMessageOption } from './resolveChatMessageOption';

describe('resolveChatMessageOption', () => {
  it('returns null without reading when no path is configured', () => {
    const readTextFile = jest.fn(() => 'unread');
    expect(
      resolveChatMessageOption({
        chatMessageFilePath: null,
        recordingEnabled: true,
        readTextFile,
      }),
    ).toEqual({ kind: 'ok', chatMessage: null });
    expect(readTextFile).not.toHaveBeenCalled();
  });

  it('rejects a chat message file when recording is disabled', () => {
    expect(
      resolveChatMessageOption({
        chatMessageFilePath: '/tmp/notice.txt',
        recordingEnabled: false,
        readTextFile: () => 'notice',
      }),
    ).toEqual({
      kind: 'error',
      message: expect.stringContaining('--chat-message-file requires --record'),
    });
  });

  it.each([
    ['newline', '  notice  \n\n', '  notice  '],
    ['carriage-return newline', '前置\r\n\r\n', '前置'],
    [
      'inner whitespace and punctuation',
      '  Example Corp。\n',
      '  Example Corp。',
    ],
  ])(
    'removes only trailing line breaks from %s content',
    (_name, content, expected) => {
      expect(
        resolveChatMessageOption({
          chatMessageFilePath: '/tmp/notice.txt',
          recordingEnabled: true,
          readTextFile: () => content,
        }),
      ).toEqual({ kind: 'ok', chatMessage: expected });
    },
  );

  it('rejects content that is empty after trailing line breaks are removed', () => {
    expect(
      resolveChatMessageOption({
        chatMessageFilePath: '/tmp/notice.txt',
        recordingEnabled: true,
        readTextFile: () => '\r\n\n',
      }),
    ).toEqual({ kind: 'error', message: expect.stringContaining('is empty') });
  });

  it('reports the path when reading the file fails', () => {
    expect(
      resolveChatMessageOption({
        chatMessageFilePath: '/tmp/missing-notice.txt',
        recordingEnabled: true,
        readTextFile: () => {
          throw new Error('ENOENT');
        },
      }),
    ).toEqual({
      kind: 'error',
      message: expect.stringContaining('/tmp/missing-notice.txt'),
    });
  });
});
