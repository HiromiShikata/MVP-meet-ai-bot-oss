import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { BotImageFileRepository } from './adapter-interfaces/BotImageFileRepository';

export const DEFAULT_TIME_ANNOUNCEMENT_MINUTES_BEFORE_END = [10, 5];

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

const parseOptionalNonNegativeInteger = (
  record: Record<string, unknown>,
  key: string,
): number | null => {
  if (record[key] === undefined) return null;
  if (
    typeof record[key] !== 'number' ||
    !Number.isInteger(record[key]) ||
    record[key] < 0
  ) {
    throw new Error(
      `Facilitator config field "${key}" must be a non-negative integer`,
    );
  }
  return record[key];
};

const parseOptionalInternalGuestNames = (
  record: Record<string, unknown>,
): string[][] | null => {
  const value = record.internalGuestNames;
  if (value === undefined) return null;
  if (!Array.isArray(value)) {
    throw new Error(
      'Facilitator config field "internalGuestNames" must be an array',
    );
  }
  return value.map((guestNames, guestIndex) => {
    if (!Array.isArray(guestNames)) {
      throw new Error(
        `Facilitator config field "internalGuestNames" guest ${guestIndex} must be an array`,
      );
    }
    return guestNames.map((name, nameIndex) => {
      if (typeof name !== 'string' || name.trim() === '') {
        throw new Error(
          `Facilitator config field "internalGuestNames" guest ${guestIndex} name ${nameIndex} must be a non-empty string`,
        );
      }
      return name;
    });
  });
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
  const externalGuestCount = parseOptionalNonNegativeInteger(
    record,
    'externalGuestCount',
  );
  const internalGuestNames = parseOptionalInternalGuestNames(record);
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
    ...(externalGuestCount === null ? {} : { externalGuestCount }),
    ...(internalGuestNames === null ? {} : { internalGuestNames }),
    ...(botImagePath === undefined
      ? {}
      : { botImagePath: botImagePath as string }),
  };
};
