import { parseFacilitatorConfig } from './FacilitatorConfigParseUseCase';
import type { BotImageFileRepository } from './adapter-interfaces/BotImageFileRepository';

const validRaw = {
  facilitatorName: 'Facilitator',
  companyName: 'テスト株式会社',
  meetingStartAt: '2027-01-10T01:00:00Z',
  meetingEndAt: '2027-01-10T02:00:00Z',
  agenda: [{ title: '議題 1', handOffText: '議題 1 に進みます。' }],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
};

const existingBotImagePaths = new Set([
  '/images/bot.png',
  '/images/bot.PNG',
  '/images/bot.jpg',
  '/images/bot.JpG',
  '/images/bot.jpeg',
  '/images/bot.JPEG',
  '/images/bot.gif',
  '/images/.png',
  '/images/.bot.png',
  '/images/..png',
]);

const botImageFileRepository: BotImageFileRepository = {
  exists: (botImagePath) => existingBotImagePaths.has(botImagePath),
};

const parse = (raw: unknown) =>
  parseFacilitatorConfig(raw, botImageFileRepository);

describe('parseFacilitatorConfig', () => {
  it('parses a valid configuration and applies the default time announcements', () => {
    const config = parse(validRaw);
    expect(config).toEqual({
      facilitatorName: 'Facilitator',
      companyName: 'テスト株式会社',
      meetingStartAtMs: Date.parse('2027-01-10T01:00:00Z'),
      meetingEndAtMs: Date.parse('2027-01-10T02:00:00Z'),
      greetingText: 'こんにちは。本日の進行を担当します。',
      closingText: '本日はありがとうございました。これで終了します。',
      agenda: [{ title: '議題 1', handOffText: '議題 1 に進みます。' }],
      timeAnnouncementMinutesBeforeEnd: [10, 5],
      botSpeakerName: 'Facilitator',
      internalSpeakerNames: ['Example Host'],
      externalSpeakerNames: ['Guest Taro'],
    });
  });

  it.each([
    [
      '04:59 in Japan time',
      '2027-01-09T19:59:00Z',
      'こんばんは。本日の進行を担当します。',
    ],
    [
      '05:00 in Japan time',
      '2027-01-09T20:00:00Z',
      'おはようございます。本日の進行を担当します。',
    ],
    [
      '09:59 in Japan time',
      '2027-01-10T00:59:00Z',
      'おはようございます。本日の進行を担当します。',
    ],
    [
      '10:00 in Japan time',
      '2027-01-10T01:00:00Z',
      'こんにちは。本日の進行を担当します。',
    ],
    [
      '17:59 in Japan time',
      '2027-01-10T08:59:00Z',
      'こんにちは。本日の進行を担当します。',
    ],
    [
      '18:00 in Japan time',
      '2027-01-10T09:00:00Z',
      'こんばんは。本日の進行を担当します。',
    ],
    [
      '23:59 in Japan time',
      '2027-01-10T14:59:00Z',
      'こんばんは。本日の進行を担当します。',
    ],
    [
      '00:00 in Japan time',
      '2027-01-10T15:00:00Z',
      'こんばんは。本日の進行を担当します。',
    ],
  ])(
    'chooses the default greeting by the start time in Japan time (%s)',
    (_label, meetingStartAt, expectedGreeting) => {
      const meetingEndAt = new Date(
        Date.parse(meetingStartAt) + 60 * 60 * 1000,
      ).toISOString();
      expect(
        parse({ ...validRaw, meetingStartAt, meetingEndAt }).greetingText,
      ).toBe(expectedGreeting);
    },
  );

  it.each([
    ['09:59 in Japan time', '2027-01-10T00:59:00Z'],
    ['18:00 in Japan time', '2027-01-10T09:00:00Z'],
    ['23:59 in Japan time', '2027-01-10T14:59:00Z'],
  ])(
    'keeps an explicit greetingText regardless of the start time (%s)',
    (_label, meetingStartAt) => {
      const meetingEndAt = new Date(
        Date.parse(meetingStartAt) + 60 * 60 * 1000,
      ).toISOString();
      expect(
        parse({
          ...validRaw,
          meetingStartAt,
          meetingEndAt,
          greetingText: '開始します。',
        }).greetingText,
      ).toBe('開始します。');
    },
  );

  it.each([
    ['not an object', 'x', 'must be a JSON object'],
    ['missing name', { ...validRaw, facilitatorName: '' }, 'facilitatorName'],
    ['missing company', { ...validRaw, companyName: undefined }, 'companyName'],
    [
      'bad start time',
      { ...validRaw, meetingStartAt: 'not-a-time' },
      'meetingStartAt',
    ],
    [
      'end before start',
      { ...validRaw, meetingEndAt: '2027-01-10T00:00:00Z' },
      'after meetingStartAt',
    ],
    ['agenda not array', { ...validRaw, agenda: 'x' }, 'agenda'],
    [
      'agenda item without handOffText',
      { ...validRaw, agenda: [{ title: 'a' }] },
      'handOffText',
    ],
    [
      'missing bot speaker name',
      { ...validRaw, botSpeakerName: '' },
      'botSpeakerName',
    ],
    [
      'missing internal speaker names',
      { ...validRaw, internalSpeakerNames: undefined },
      'internalSpeakerNames',
    ],
    [
      'internal speaker names is not an array',
      { ...validRaw, internalSpeakerNames: 'x' },
      'internalSpeakerNames',
    ],
    [
      'internal speaker names is empty',
      { ...validRaw, internalSpeakerNames: [] },
      'internalSpeakerNames',
    ],
    [
      'internal speaker name is not a string',
      { ...validRaw, internalSpeakerNames: [1] },
      'internalSpeakerNames',
    ],
    [
      'internal speaker name is empty',
      { ...validRaw, internalSpeakerNames: [''] },
      'internalSpeakerNames',
    ],
    [
      'old tenant user names key is not a fallback',
      (() => {
        const raw = Object.fromEntries(
          Object.entries(validRaw).filter(
            ([key]) => key !== 'internalSpeakerNames',
          ),
        );
        return { ...raw, tenantUserNames: ['Example Host'] };
      })(),
      'internalSpeakerNames',
    ],
    [
      'missing external speaker names',
      Object.fromEntries(
        Object.entries(validRaw).filter(
          ([key]) => key !== 'externalSpeakerNames',
        ),
      ),
      'externalSpeakerNames',
    ],
    [
      'external speaker names is not an array',
      { ...validRaw, externalSpeakerNames: 'Guest Taro' },
      'externalSpeakerNames',
    ],
    [
      'external speaker name is empty',
      { ...validRaw, externalSpeakerNames: [''] },
      'externalSpeakerNames',
    ],
    [
      'non-integer announcement',
      { ...validRaw, timeAnnouncementMinutesBeforeEnd: [1.5] },
      'positive integer',
    ],
  ])('rejects %s', (_label, raw, message) => {
    expect(() => parse(raw)).toThrow(message);
  });

  it('accepts an empty external speaker list, which keeps recording from ever starting', () => {
    const config = parse({
      ...validRaw,
      externalSpeakerNames: [],
    });
    expect(config.externalSpeakerNames).toEqual([]);
  });

  it('sorts and de-duplicates configured time announcements, largest first', () => {
    const config = parse({
      ...validRaw,
      timeAnnouncementMinutesBeforeEnd: [5, 10, 5, 2],
    });
    expect(config.timeAnnouncementMinutesBeforeEnd).toEqual([10, 5, 2]);
  });

  it.each([
    ['lowercase png', '/images/bot.png'],
    ['uppercase png', '/images/bot.PNG'],
    ['lowercase jpg', '/images/bot.jpg'],
    ['mixed-case jpg', '/images/bot.JpG'],
    ['lowercase jpeg', '/images/bot.jpeg'],
    ['uppercase jpeg', '/images/bot.JPEG'],
    ['hidden png', '/images/.bot.png'],
    ['double-dot png', '/images/..png'],
  ])('accepts an existing %s bot image', (_label, botImagePath) => {
    expect(parse({ ...validRaw, botImagePath }).botImagePath).toBe(
      botImagePath,
    );
  });

  it.each([
    ['an existing unsupported extension', '/images/bot.gif'],
    ['a missing file', '/images/missing.png'],
    ['a non-string value', 42],
    ['a basename consisting only of the extension', '/images/.png'],
  ])('rejects %s as a bot image', (_label, botImagePath) => {
    expect(() => parse({ ...validRaw, botImagePath })).toThrow(
      'Facilitator config field "botImagePath" must be an existing PNG or JPEG file',
    );
  });
});

describe('parseFacilitatorConfig removed guest fields', () => {
  it.each<[string, Record<string, unknown>]>([
    [
      'well-formed values',
      {
        externalGuestCount: 1,
        internalGuestNames: [['Hanako Aoyama']],
      },
    ],
    [
      'values of the wrong type',
      { externalGuestCount: '1', internalGuestNames: 'Hanako Aoyama' },
    ],
    ['null values', { externalGuestCount: null, internalGuestNames: null }],
  ])('drops the removed guest fields holding %s', (_values, removedFields) => {
    expect(parse({ ...validRaw, ...removedFields })).toEqual(parse(validRaw));
  });
});
