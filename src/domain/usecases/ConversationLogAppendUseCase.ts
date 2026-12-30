import {
  ConversationLogEntry,
  ConversationLogRepository,
} from './ConversationLogRepository';

type ConversationLogUtterance = ConversationLogEntry & {
  startedAtMs?: number;
  recorderStartedAtMs?: number | null;
};

export const resolveConversationLogSpeaker = <
  Entry extends { speakerName: string },
>(
  speakerName: string | null,
  entry: Entry,
): Entry | 'pending' =>
  speakerName === null || speakerName.trim() === ''
    ? 'pending'
    : { ...entry, speakerName };

const isConversationLogText = (text: string): boolean =>
  text.replace(/[\p{P}\p{S}\p{Z}\s]/gu, '') !== '';

export const appendConversationLogEntry = async (
  repository: ConversationLogRepository,
  entry: ConversationLogUtterance,
  previous: ConversationLogEntry | null,
): Promise<boolean> => {
  if (!isConversationLogText(entry.text)) return false;
  if (
    previous?.speakerName === entry.speakerName &&
    previous.text === entry.text
  )
    return false;
  const recordingOffsetMs =
    entry.recorderStartedAtMs === null ||
    entry.recorderStartedAtMs === undefined ||
    entry.startedAtMs === undefined ||
    entry.startedAtMs < entry.recorderStartedAtMs
      ? null
      : entry.startedAtMs - entry.recorderStartedAtMs;
  await repository.append({
    speakerName: entry.speakerName,
    speakerRole: entry.speakerRole,
    atMs: entry.startedAtMs ?? entry.atMs,
    recordingOffsetMs,
    text: entry.text,
  });
  return true;
};
