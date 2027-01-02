import { FACILITATOR_VOICES } from '../entities/FacilitatorVoice';
import { parseFacilitatorConfig } from './FacilitatorConfigParseUseCase';
import type { BotImageFileRepository } from './adapter-interfaces/BotImageFileRepository';

const baseConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'Example Company',
  meetingStartAt: '2027-01-10T01:00:00Z',
  meetingEndAt: '2027-01-10T02:00:00Z',
  agenda: [],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Example Guest'],
};

const botImageFileRepository: BotImageFileRepository = {
  exists: () => true,
};

const parse = (input: unknown) =>
  parseFacilitatorConfig(input, botImageFileRepository);

describe('parseFacilitatorConfig configured voice and lines', () => {
  it('accepts exactly the built-in Live API voices', () => {
    expect(FACILITATOR_VOICES).toEqual([
      'aabha',
      'alloy',
      'ash',
      'bailin',
      'ballad',
      'beacon',
      'bossa',
      'brise',
      'calandria',
      'cedar',
      'cinder',
      'compas',
      'coral',
      'delta',
      'destello',
      'echo',
      'flitz',
      'gleam',
      'halo',
      'harema',
      'hornero',
      'juni',
      'lino',
      'luciernaga',
      'marin',
      'meridian',
      'nader',
      'nira',
      'noeul',
      'nuri',
      'orkun',
      'pearl',
      'quartz',
      'ripple',
      'sage',
      'sandeul',
      'senda',
      'shida',
      'shimmer',
      'sillage',
      'stone',
      'tanyang',
      'tempo',
      'verse',
      'vesper',
      'willow',
      'yaz',
      'yomna',
    ]);
  });

  it('parses supported voice and usable lines while ignoring accepted unused scenes', () => {
    const config = parse({
      ...baseConfig,
      voice: 'cedar',
      lines: [
        {
          sceneKey: 'consentBoth',
          text: '録画と文字起こしを行ってよいでしょうか',
          reading: { term: '録画', yomi: 'ろくが' },
        },
        {
          sceneKey: 'wrapUp',
          text: '終了まであと5分です',
          reading: { term: '終了', yomi: 'しゅうりょう' },
        },
        { sceneKey: 'joinedLate', text: '遅れて参加しました', reading: null },
        { sceneKey: 'consentBoth', text: '', reading: null },
        {
          sceneKey: 'stopRequested',
          text: '録画を停止します',
          reading: { term: '停止', yomi: 'ていし' },
        },
        {
          sceneKey: 'consentBoth',
          text: '最後の同意質問',
          reading: { term: '同意', yomi: 'どうい' },
        },
        {
          sceneKey: 'consentBoth',
          text: '最終版の同意質問',
          reading: { term: '最終版', yomi: 'さいしゅうばん' },
        },
      ],
    });

    expect(config.voice).toBe('cedar');
    expect(config.spokenLines).toEqual({
      consentBoth: '最終版の同意質問',
      wrapUp: '終了まであと5分です',
      stopRequested: '録画を停止します',
    });
  });

  it('omits voice and spokenLines when they have no usable values', () => {
    expect(parse({ ...baseConfig, voice: '   ', lines: [] })).toEqual(
      expect.not.objectContaining({
        voice: expect.anything(),
        spokenLines: expect.anything(),
      }),
    );
    expect(parse(baseConfig)).toEqual(
      expect.not.objectContaining({ spokenLines: expect.anything() }),
    );
  });

  it.each([
    ['unsupported voice', 'ExampleVoice'],
    ['non-string voice', 42],
  ])('rejects %s with the value named', (...[, voice]) => {
    expect(() => parse({ ...baseConfig, voice })).toThrow(
      `Facilitator config field "voice" has an unsupported voice name: ${voice}`,
    );
  });

  it.each([
    [
      'a custom voice id with its description',
      { voice: 'voice_abc123', voiceDescription: 'A calm Japanese voice.' },
      { voice: 'voice_abc123', voiceDescription: 'A calm Japanese voice.' },
    ],
    [
      'a built-in voice name without a description',
      { voice: 'harema' },
      { voice: 'harema' },
    ],
  ])('parses %s', (...[, input, expected]) => {
    expect(parse({ ...baseConfig, ...input })).toMatchObject(expected);
  });

  it.each([
    [
      'a custom voice id without a description',
      { voice: 'voice_abc123' },
      'Facilitator config field "voiceDescription" must be a non-empty string when voice is a custom voice id',
    ],
    [
      'a blank description with a custom voice id',
      { voice: 'voice_abc123', voiceDescription: '   ' },
      'Facilitator config field "voiceDescription" must be a non-empty string when voice is a custom voice id',
    ],
    [
      'a description with a built-in voice name',
      { voice: 'cedar', voiceDescription: 'A calm voice.' },
      'Facilitator config field "voiceDescription" is only allowed with a custom voice id',
    ],
    [
      'a description without any voice',
      { voiceDescription: 'A calm voice.' },
      'Facilitator config field "voiceDescription" is only allowed with a custom voice id',
    ],
    [
      'a voice id prefix with no id after it',
      { voice: 'voice_' },
      'Facilitator config field "voice" has an unsupported voice name: voice_',
    ],
  ])('rejects %s with the reason named', (...[, input, message]) => {
    expect(() => parse({ ...baseConfig, ...input })).toThrow(message);
  });

  it.each([
    ['non-array lines', 'not-an-array'],
    ['non-object item', ['not-an-object']],
    ['missing scene key', [{ text: 'line' }]],
    ['non-string scene key', [{ sceneKey: 3, text: 'line' }]],
    ['missing text', [{ sceneKey: 'consentBoth' }]],
    ['non-string text', [{ sceneKey: 'consentBoth', text: 3 }]],
  ])('rejects %s with an error naming lines', (...[, lines]) => {
    expect(() => parse({ ...baseConfig, lines })).toThrow('lines');
  });

  it('rejects an unsupported scene key with the key named', () => {
    expect(() =>
      parse({
        ...baseConfig,
        lines: [{ sceneKey: 'grantedboth', text: 'configured line' }],
      }),
    ).toThrow(
      'Facilitator config field "lines" has an unsupported scene key: grantedboth',
    );
  });
});
