import {
  isAskToJoinButtonLabel,
  isPlainJoinButtonLabel,
  parseOtherParticipantCountFromBadgeTexts,
  parseOtherParticipantCountFromPreJoinText,
} from './MeetParticipantTextParser';

describe('parseOtherParticipantCountFromPreJoinText', () => {
  it.each<[string, string, number | null]>([
    ['one Japanese name', 'Example Person さんがこの通話に参加しています', 1],
    [
      'two Japanese names',
      'Example Person さんと Example Person さんがこの通話に参加しています',
      2,
    ],
    [
      'comma separated names with others count',
      'A さん、B さん、他 3 人がこの通話に参加しています',
      5,
    ],
    [
      'others count without spaces',
      'A さん、B さん、他3人がこの通話に参加しています',
      5,
    ],
    ['English single', 'Alice is in this call', 1],
    ['English pair', 'Alice and Bob are in this call', 2],
    ['English with others', 'A, B, and 3 others are in this call', 5],
    ['explicit empty Japanese', '他に誰もいません', 0],
    ['explicit empty Japanese kana', 'ほかに誰もいません', 0],
    ['explicit empty English', 'No one else is here', 0],
    ['ready prompt Japanese only', '参加の準備は整いましたか', 0],
    ['ready prompt English only', 'Ready to join?', 0],
    [
      'names present inside a text with the ready prompt',
      '参加の準備は整いましたか\nExample Person さんがこの通話に参加しています',
      1,
    ],
    ['empty text', '', null],
    ['unrelated text', 'Meeting details', null],
  ])('%s', (_name, text, expected) => {
    expect(parseOtherParticipantCountFromPreJoinText(text)).toBe(expected);
  });
});

describe('parseOtherParticipantCountFromBadgeTexts', () => {
  it.each<[string, string[], number | null]>([
    ['bare number is the total including the bot', ['2'], 1],
    ['bot alone', ['1'], 0],
    ['never negative', ['0'], 0],
    ['Japanese prefix', ['ユーザー 3'], 2],
    ['participants prefix', ['Participants 4'], 3],
    ['people prefix is case-insensitive', ['PEOPLE 5'], 4],
    ['everyone prefix', ['everyone 2'], 1],
    ['Japanese everyone prefix', ['全員 6'], 5],
    ['Japanese participants prefix', ['参加者 2'], 1],
    ['surrounding whitespace', ['  7  '], 6],
    ['first matching text wins', ['Chat', '3', '9'], 2],
    ['no matching text', ['Chat', 'Leave call'], null],
    ['empty list', [], null],
    ['text with other words around the number', ['Meeting 2 details'], null],
  ])('%s', (_name, texts, expected) => {
    expect(parseOtherParticipantCountFromBadgeTexts(texts)).toBe(expected);
  });
});

describe('isPlainJoinButtonLabel', () => {
  it.each<[string, boolean]>([
    ['参加', true],
    ['今すぐ参加', true],
    ['Join', true],
    ['Join now', true],
    ['join now', true],
    ['JOIN', true],
    ['  参加  ', true],
    ['  Join now ', true],
    ['参加をリクエスト', false],
    ['このデバイスでも参加', false],
    ['このデバイスに切り替える', false],
    ['Ask to join', false],
    ['参加（音声には電話を使用）', false],
    ['Join and use a phone for audio', false],
    ['', false],
  ])('label %j -> %s', (label, expected) => {
    expect(isPlainJoinButtonLabel(label)).toBe(expected);
  });
});

describe('isAskToJoinButtonLabel', () => {
  const cases: { label: string; expected: boolean }[] = [
    { label: '参加をリクエスト', expected: true },
    { label: 'Ask to join', expected: true },
    { label: ' ask to join ', expected: true },
    { label: '参加', expected: false },
    { label: 'Join now', expected: false },
    { label: '', expected: false },
  ];

  it.each(cases)('$label -> $expected', ({ label, expected }) => {
    expect(isAskToJoinButtonLabel(label)).toBe(expected);
  });
});
