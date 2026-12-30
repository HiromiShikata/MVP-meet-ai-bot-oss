import { appendFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  ConversationLogEntry,
  ConversationLogRepository,
} from '../../domain/usecases/ConversationLogRepository';

const recordingTime = (offsetMs: number): string =>
  new Date(offsetMs).toISOString().slice(11, 19);

const transcriptLine = (entry: ConversationLogEntry): string => {
  const offset =
    entry.recordingOffsetMs === null
      ? ''
      : ` / ${recordingTime(entry.recordingOffsetMs)}`;
  const text = entry.text.replace(/\s*\n\s*/g, ' ');
  return `[${new Date(entry.atMs).toISOString()}${offset}] ${entry.speakerName}: ${text}\n`;
};

export class FileConversationLogRepository implements ConversationLogRepository {
  private readonly filePath: string;
  private readonly transcriptFilePath: string;

  constructor(outputDirectory: string) {
    this.filePath = join(outputDirectory, 'conversation-log.jsonl');
    this.transcriptFilePath = join(outputDirectory, 'transcript.txt');
  }
  append = async (entry: ConversationLogEntry): Promise<void> => {
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, JSON.stringify(entry) + '\n', 'utf8');
    await appendFile(this.transcriptFilePath, transcriptLine(entry), 'utf8');
  };
  discard = async (): Promise<void> => {
    await rm(this.filePath, { force: true });
    await rm(this.transcriptFilePath, { force: true });
  };
}
