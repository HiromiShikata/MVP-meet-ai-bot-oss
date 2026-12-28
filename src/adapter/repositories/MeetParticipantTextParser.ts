const PLAIN_JOIN_LABELS = ['参加', '今すぐ参加', 'join', 'join now'];
const ASK_TO_JOIN_LABELS = ['参加をリクエスト', 'ask to join'];

const JAPANESE_PRESENT_PATTERN = /^(.*)この通話に参加しています/m;
const ENGLISH_PRESENT_PATTERN = /^(.+?)\s+(?:is|are) in this call/im;
const EMPTY_PHRASES = [
  '他に誰もいません',
  'ほかに誰もいません',
  'No one else is here',
];
const READY_PROMPTS = ['参加の準備は整いましたか', 'Ready to join?'];
const BADGE_PATTERN =
  /^\s*(?:ユーザー|people|participants?|everyone|全員|参加者)?\s*(\d+)\s*$/i;

const countJapaneseNames = (names: string): number => {
  const honorifics = names.match(/さん/g)?.length ?? 0;
  const others = names.match(/他\s*(\d+)\s*人/);
  return honorifics + (others === null ? 0 : Number(others[1]));
};

const countEnglishNames = (names: string): number => {
  const others = names.match(/(\d+)\s+others?/i);
  const remaining = names.replace(/(?:and\s+)?\d+\s+others?/i, '');
  const listed = remaining
    .split(/,|\s+and\s+/i)
    .filter((name) => name.trim().length > 0).length;
  return listed + (others === null ? 0 : Number(others[1]));
};

export const parseOtherParticipantCountFromPreJoinText = (
  text: string,
): number | null => {
  const lowered = text.toLowerCase();
  if (EMPTY_PHRASES.some((phrase) => lowered.includes(phrase.toLowerCase()))) {
    return 0;
  }
  const japanese = text.match(JAPANESE_PRESENT_PATTERN);
  if (japanese !== null) {
    return countJapaneseNames(japanese[1]);
  }
  const english = text.match(ENGLISH_PRESENT_PATTERN);
  if (english !== null) {
    return countEnglishNames(english[1]);
  }
  if (READY_PROMPTS.some((prompt) => lowered.includes(prompt.toLowerCase()))) {
    return 0;
  }
  return null;
};

export const parseOtherParticipantCountFromBadgeTexts = (
  texts: string[],
): number | null => {
  for (const text of texts) {
    const match = text.match(BADGE_PATTERN);
    if (match !== null) {
      return Math.max(0, Number(match[1]) - 1);
    }
  }
  return null;
};

export const isPlainJoinButtonLabel = (label: string): boolean =>
  PLAIN_JOIN_LABELS.includes(label.trim().toLowerCase());

export const isAskToJoinButtonLabel = (label: string): boolean =>
  ASK_TO_JOIN_LABELS.includes(label.trim().toLowerCase());
