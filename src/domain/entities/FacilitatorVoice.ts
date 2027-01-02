export const FACILITATOR_VOICES = [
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
] as const;

export type FacilitatorVoice = (typeof FACILITATOR_VOICES)[number];

export const FACILITATOR_DEFAULT_VOICE: FacilitatorVoice = 'harema';

export type FacilitatorCustomVoiceId = `voice_${string}`;

export type FacilitatorVoiceSetting =
  FacilitatorVoice | FacilitatorCustomVoiceId;

export const isFacilitatorCustomVoiceId = (
  value: string,
): value is FacilitatorCustomVoiceId =>
  value.startsWith('voice_') && value.length > 'voice_'.length;
