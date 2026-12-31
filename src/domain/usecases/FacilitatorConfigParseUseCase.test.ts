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

describe('parseFacilitatorConfig guest fields', () => {
  it.each<[number, string[][]]>([
    [0, []],
    [1, [[]]],
    [3, [['Hanako Aoyama', 'hanako.aoyama'], [], ['青山 花子']]],
  ])(
    'parses externalGuestCount %s and internalGuestNames %j',
    (externalGuestCount, internalGuestNames) => {
      const config = parse({
        ...validRaw,
        externalGuestCount,
        internalGuestNames,
      });
      expect(config).toHaveProperty('externalGuestCount', externalGuestCount);
      expect(config).toHaveProperty('internalGuestNames', internalGuestNames);
    },
  );

  it.each([
    ['externalGuestCount', { internalGuestNames: [['Hanako Aoyama']] }],
    ['internalGuestNames', { externalGuestCount: 1 }],
  ])('accepts a configuration without %s', (absentKey, presentFields) => {
    const config = parse({ ...validRaw, ...presentFields });
    expect(config).not.toHaveProperty(absentKey);
    expect(config.externalSpeakerNames).toEqual(['Guest Taro']);
  });

  it('adds neither guest field to a configuration that has none', () => {
    const config = parse(validRaw);
    expect(config).not.toHaveProperty('externalGuestCount');
    expect(config).not.toHaveProperty('internalGuestNames');
  });

  it('does not return internalGuestNamesComplete', () => {
    const config = parse({ ...validRaw, internalGuestNamesComplete: true });
    expect(config).not.toHaveProperty('internalGuestNamesComplete');
  });

  it.each<[string, unknown]>([
    ['externalGuestCount', '1'],
    ['externalGuestCount', -1],
    ['externalGuestCount', 1.5],
    ['externalGuestCount', null],
    ['externalGuestCount', Number.NaN],
    ['internalGuestNames', 'Hanako Aoyama'],
    ['internalGuestNames', true],
    ['internalGuestNames', 1],
    ['internalGuestNames', {}],
    ['internalGuestNames', null],
    ['internalGuestNames', ['Hanako Aoyama']],
    ['internalGuestNames', [['Hanako Aoyama'], 'Ichiro Midori']],
    ['internalGuestNames', [null]],
    ['internalGuestNames', [[1]]],
    ['internalGuestNames', [[null]]],
    ['internalGuestNames', [['Hanako Aoyama', '']]],
    ['internalGuestNames', [['  ']]],
  ])('rejects %s set to %j', (key, value) => {
    expect(() =>
      parse({
        ...validRaw,
        externalGuestCount: 1,
        internalGuestNames: [],
        [key]: value,
      }),
    ).toThrow(`Facilitator config field "${key}"`);
  });
});
