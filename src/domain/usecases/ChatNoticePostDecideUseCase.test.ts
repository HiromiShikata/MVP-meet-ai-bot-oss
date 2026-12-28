import { ChatNoticePostDecision } from '../entities/ChatNoticePostDecision';
import { ChatNoticePostDecideUseCase } from './ChatNoticePostDecideUseCase';

describe('ChatNoticePostDecideUseCase', () => {
  it.each<
    [
      string,
      {
        chatMessage: string | null;
        alreadyAttempted: boolean;
        admitted: boolean;
      },
      ChatNoticePostDecision,
    ]
  >([
    [
      'skips when chat is not configured before checking admission',
      { chatMessage: null, alreadyAttempted: false, admitted: false },
      { action: 'skip', reason: 'not-configured' },
    ],
    [
      'skips when admission has not been confirmed',
      { chatMessage: 'notice', alreadyAttempted: false, admitted: false },
      { action: 'skip', reason: 'not-admitted' },
    ],
    [
      'skips after the post was already attempted',
      { chatMessage: 'notice', alreadyAttempted: true, admitted: true },
      { action: 'skip', reason: 'already-attempted' },
    ],
    [
      'posts an admitted configured notice once',
      { chatMessage: 'notice', alreadyAttempted: false, admitted: true },
      { action: 'post', reason: null },
    ],
  ])('%s', (_name, input, expected) => {
    expect(new ChatNoticePostDecideUseCase().run(input)).toEqual(expected);
  });
});
