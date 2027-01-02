import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  ensureOwnerOnlyDirectory,
  openOwnerOnlyAppendHandle,
} from './ownerOnlyFileSystem';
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
    ensureOwnerOnlyDirectory(dirname(this.filePath));
    await this.appendOwnerOnly(this.filePath, JSON.stringify(entry) + '\n');
    await this.appendOwnerOnly(this.transcriptFilePath, transcriptLine(entry));
  };

  private appendOwnerOnly = async (
    path: string,
    data: string,
  ): Promise<void> => {
    const handle = await openOwnerOnlyAppendHandle(path);
    try {
      await handle.appendFile(data, 'utf8');
    } finally {
      await handle.close();
    }
  };
  discard = async (): Promise<void> => {
    await rm(this.filePath, { force: true });
    await rm(this.transcriptFilePath, { force: true });
  };
}
