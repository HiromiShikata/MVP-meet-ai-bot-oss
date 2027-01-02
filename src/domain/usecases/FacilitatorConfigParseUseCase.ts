import {
  FacilitatorConfig,
  FacilitatorLineSceneKey,
} from '../entities/FacilitatorConfig';
import {
  FACILITATOR_VOICES,
  FacilitatorVoiceSetting,
  isFacilitatorCustomVoiceId,
} from '../entities/FacilitatorVoice';
import { BotImageFileRepository } from './adapter-interfaces/BotImageFileRepository';

export const DEFAULT_TIME_ANNOUNCEMENT_MINUTES_BEFORE_END = [10, 5];

const FACILITATOR_LINE_SCENE_KEYS: readonly FacilitatorLineSceneKey[] = [
  'selfIntroduction',
  'consentBoth',
  'consentTranscriptOnly',
  'grantedBoth',
  'grantedTranscriptOnly',
  'refusedBoth',
  'notHeard',
  'stopRequested',
  'askedIfRobot',
  'joinedLate',
  'agendaConfirmation',
  'timeRemaining',
  'wrapUp',
  'closing',
];

const requireNonEmptyString = (
  record: Record<string, unknown>,
  key: string,
): string => {
  const value = record[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(
      `Facilitator config field "${key}" must be a non-empty string`,
    );
  }
  return value;
};

const parseIsoTimeMs = (
  record: Record<string, unknown>,
  key: string,
): number => {
  const text = requireNonEmptyString(record, key);
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) {
    throw new Error(
      `Facilitator config field "${key}" must be an ISO 8601 time`,
    );
  }
  return ms;
};

const parseOptionalString = (
  record: Record<string, unknown>,
  key: string,
  fallback: string,
): string => {
  if (record[key] === undefined) return fallback;
  return requireNonEmptyString(record, key);
};

const parseAgenda = (
  record: Record<string, unknown>,
): FacilitatorConfig['agenda'] => {
  const value = record['agenda'];
  if (!Array.isArray(value)) {
    throw new Error('Facilitator config field "agenda" must be an array');
  }
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error(`Facilitator config agenda[${index}] must be an object`);
    }
    const agendaItem = item as Record<string, unknown>;
    return {
      title: requireNonEmptyString(agendaItem, 'title'),
      handOffText: requireNonEmptyString(agendaItem, 'handOffText'),
    };
  });
};

const parseAnnouncementMinutes = (
  record: Record<string, unknown>,
): number[] => {
  const value = record['timeAnnouncementMinutesBeforeEnd'];
  if (value === undefined)
    return [...DEFAULT_TIME_ANNOUNCEMENT_MINUTES_BEFORE_END];
  if (!Array.isArray(value)) {
    throw new Error(
      'Facilitator config field "timeAnnouncementMinutesBeforeEnd" must be an array',
    );
  }
  const minutes = value.map((item) => {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      throw new Error(
        'Facilitator config time announcements must be positive integer minutes',
      );
    }
    return item;
  });
  return [...new Set(minutes)].sort((a, b) => b - a);
};

const parseNameListAllowEmpty = (
  record: Record<string, unknown>,
  key: string,
): string[] => {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw new Error(`Facilitator config field "${key}" must be an array`);
  }
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new Error(
        `Facilitator config ${key}[${index}] must be a non-empty string`,
      );
    }
    return item;
  });
};

const parseNameList = (
  record: Record<string, unknown>,
  key: string,
): string[] => {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw new Error(`Facilitator config field "${key}" must be an array`);
  }
  if (value.length === 0) {
    throw new Error(`Facilitator config field "${key}" must not be empty`);
  }
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new Error(
        `Facilitator config ${key}[${index}] must be a non-empty string`,
      );
    }
    return item;
  });
};

const parseVoice = (
  record: Record<string, unknown>,
): FacilitatorConfig['voice'] => {
  const value = record.voice;
  if (value === undefined || (typeof value === 'string' && value.trim() === ''))
    return undefined;
  if (
    typeof value !== 'string' ||
    !(
      FACILITATOR_VOICES.includes(
        value as (typeof FACILITATOR_VOICES)[number],
      ) || isFacilitatorCustomVoiceId(value)
    )
  ) {
    throw new Error(
      `Facilitator config field "voice" has an unsupported voice name: ${String(value)}`,
    );
  }
  return value as FacilitatorVoiceSetting;
};

const parseVoiceDescription = (
  record: Record<string, unknown>,
  voice: FacilitatorConfig['voice'],
): string | undefined => {
  const value = record.voiceDescription;
  const customVoice = voice !== undefined && isFacilitatorCustomVoiceId(voice);
  if (
    value === undefined ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    if (customVoice) {
      throw new Error(
        'Facilitator config field "voiceDescription" must be a non-empty string when voice is a custom voice id',
      );
    }
    return undefined;
  }
  if (!customVoice) {
    throw new Error(
      'Facilitator config field "voiceDescription" is only allowed with a custom voice id',
    );
  }
  if (typeof value !== 'string') {
    throw new Error(
      'Facilitator config field "voiceDescription" must be a non-empty string when voice is a custom voice id',
    );
  }
  return value;
};

const parseSpokenLines = (
  record: Record<string, unknown>,
): FacilitatorConfig['spokenLines'] => {
  const value = record.lines;
  if (value === undefined) return undefined;
  if (!Array.isArray(value))
    throw new Error('Facilitator config field "lines" must be an array');
  const spokenLines: FacilitatorConfig['spokenLines'] = {};
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'object' || item === null || Array.isArray(item))
      throw new Error(`Facilitator config lines[${index}] must be an object`);
    const line = item as Record<string, unknown>;
    if (typeof line.sceneKey !== 'string' || typeof line.text !== 'string')
      throw new Error(
        `Facilitator config lines[${index}] must have string sceneKey and text`,
      );
    if (
      !FACILITATOR_LINE_SCENE_KEYS.includes(
        line.sceneKey as FacilitatorLineSceneKey,
      )
    ) {
      throw new Error(
        `Facilitator config field "lines" has an unsupported scene key: ${line.sceneKey}`,
      );
    }
    if (
      line.text.trim() !== '' &&
      ![
        'selfIntroduction',
        'agendaConfirmation',
        'closing',
        'joinedLate',
      ].includes(line.sceneKey)
    ) {
      spokenLines[line.sceneKey as FacilitatorLineSceneKey] = line.text;
    }
  }
  return Object.keys(spokenLines).length > 0 ? spokenLines : undefined;
};

export const parseFacilitatorConfig = (
  raw: unknown,
  botImageFileRepository: BotImageFileRepository,
): FacilitatorConfig => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Facilitator config must be a JSON object');
  }
  const record = raw as Record<string, unknown>;
  const botImagePath = record.botImagePath;
  const botImageBasename =
    typeof botImagePath === 'string'
      ? botImagePath.slice(botImagePath.lastIndexOf('/') + 1)
      : null;
  const botImageExtension =
    botImageBasename === null
      ? null
      : botImageBasename.slice(botImageBasename.lastIndexOf('.'));
  if (
    botImagePath !== undefined &&
    (typeof botImagePath !== 'string' ||
      !botImageFileRepository.exists(botImagePath) ||
      !/\.(png|jpe?g)$/i.test(botImageExtension ?? '') ||
      botImageBasename === botImageExtension)
  ) {
    throw new Error(
      'Facilitator config field "botImagePath" must be an existing PNG or JPEG file',
    );
  }
  const meetingStartAtMs = parseIsoTimeMs(record, 'meetingStartAt');
  const meetingEndAtMs = parseIsoTimeMs(record, 'meetingEndAt');
  if (meetingEndAtMs <= meetingStartAtMs) {
    throw new Error(
      'Facilitator config meetingEndAt must be after meetingStartAt',
    );
  }
  const voice = parseVoice(record);
  const voiceDescription = parseVoiceDescription(record, voice);
  const spokenLines = parseSpokenLines(record);
  return {
    facilitatorName: requireNonEmptyString(record, 'facilitatorName'),
    companyName: requireNonEmptyString(record, 'companyName'),
    meetingStartAtMs,
    meetingEndAtMs,
    greetingText: parseOptionalString(
      record,
      'greetingText',
      'こんにちは。本日の進行を担当します。',
    ),
    closingText: parseOptionalString(
      record,
      'closingText',
      '本日はありがとうございました。これで終了します。',
    ),
    agenda: parseAgenda(record),
    timeAnnouncementMinutesBeforeEnd: parseAnnouncementMinutes(record),
    botSpeakerName: requireNonEmptyString(record, 'botSpeakerName'),
    internalSpeakerNames: parseNameList(record, 'internalSpeakerNames'),
    externalSpeakerNames: parseNameListAllowEmpty(
      record,
      'externalSpeakerNames',
    ),
    ...(botImagePath === undefined
      ? {}
      : { botImagePath: botImagePath as string }),
    ...(voice === undefined ? {} : { voice }),
    ...(voiceDescription === undefined ? {} : { voiceDescription }),
    ...(spokenLines === undefined ? {} : { spokenLines }),
  };
};
