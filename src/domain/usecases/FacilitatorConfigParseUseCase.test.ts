import { parseFacilitatorConfig } from './FacilitatorConfigParseUseCase';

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

describe('parseFacilitatorConfig', () => {
  it('parses a valid configuration and applies the default time announcements', () => {
    const config = parseFacilitatorConfig(validRaw);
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
    expect(() => parseFacilitatorConfig(raw)).toThrow(message);
  });

  it('accepts an empty external speaker list, which keeps recording from ever starting', () => {
    const config = parseFacilitatorConfig({
      ...validRaw,
      externalSpeakerNames: [],
    });
    expect(config.externalSpeakerNames).toEqual([]);
  });

  it('sorts and de-duplicates configured time announcements, largest first', () => {
    const config = parseFacilitatorConfig({
      ...validRaw,
      timeAnnouncementMinutesBeforeEnd: [5, 10, 5, 2],
    });
    expect(config.timeAnnouncementMinutesBeforeEnd).toEqual([10, 5, 2]);
  });

  it.each([
    ['a missing bot image', '/path/that/does/not/exist.png'],
    ['an unsupported bot image extension', '/path/to/bot.gif'],
  ])('rejects %s', (_label, botImagePath) => {
    expect(() =>
      parseFacilitatorConfig({ ...validRaw, botImagePath }),
    ).toThrow();
  });
});
