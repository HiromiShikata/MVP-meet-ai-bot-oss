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

  it('parses a supported voice and usable lines while ignoring unknown fields and scenes', () => {
    const config = parse({
      ...baseConfig,
      voice: 'cedar',
      lines: [
        { sceneKey: 'consentBoth', text: 'recording question' },
        { sceneKey: 'wrapUp', text: 'wrap-up announcement' },
        { sceneKey: 'joinedLate', text: 'ignored scene' },
        { sceneKey: 'consentBoth', text: '' },
        { sceneKey: 'stopRequested', text: '  preserved verbatim  ' },
        { sceneKey: 'consentBoth', text: 'final question' },
        { sceneKey: 'consentBoth', text: 'ignored', reading: 'ignored' },
      ],
    });

    expect(config.voice).toBe('cedar');
    expect(config.spokenLines).toEqual({
      consentBoth: 'final question',
      wrapUp: 'wrap-up announcement',
      stopRequested: '  preserved verbatim  ',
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
  ])('rejects %s with the value named', (_label, voice) => {
    expect(() => parse({ ...baseConfig, voice })).toThrow(
      `Facilitator config field "voice" has an unsupported voice name: ${voice}`,
    );
  });

  it.each([
    ['non-array lines', 'not-an-array'],
    ['non-object item', ['not-an-object']],
    ['missing scene key', [{ text: 'line' }]],
    ['non-string scene key', [{ sceneKey: 3, text: 'line' }]],
    ['missing text', [{ sceneKey: 'consentBoth' }]],
    ['non-string text', [{ sceneKey: 'consentBoth', text: 3 }]],
  ])('rejects %s with an error naming lines', (_label, lines) => {
    expect(() => parse({ ...baseConfig, lines })).toThrow('lines');
  });
});
