import { ChatNoticePostDecision } from '../entities/ChatNoticePostDecision';

export class ChatNoticePostDecideUseCase {
  run = (input: {
    chatMessage: string | null;
    alreadyAttempted: boolean;
    admitted: boolean;
  }): ChatNoticePostDecision => {
    if (input.chatMessage === null) {
      return { action: 'skip', reason: 'not-configured' };
    }
    if (!input.admitted) {
      return { action: 'skip', reason: 'not-admitted' };
    }
    if (input.alreadyAttempted) {
      return { action: 'skip', reason: 'already-attempted' };
    }
    return { action: 'post', reason: null };
  };
}
