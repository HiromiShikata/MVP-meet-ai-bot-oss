import { appendFileSync, mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { VoiceSessionEventLog } from '../../domain/usecases/adapter-interfaces/VoiceSessionEventLog';

export class FileVoiceSessionEventRepository implements VoiceSessionEventLog {
  private transcriptsAllowed = false;
  private transcriptsDiscarded = false;

  constructor(private readonly filePath: string) {}

  append = (event: Record<string, unknown>): void => {
    const eventType = typeof event.type === 'string' ? event.type : '';
    if (this.transcriptsDiscarded) return;
    if (eventType.includes('transcript') && !this.transcriptsAllowed) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, `${JSON.stringify(event)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  };

  allowTranscripts = (): void => {
    if (this.transcriptsDiscarded) return;
    this.transcriptsAllowed = true;
  };

  discardTranscripts = async (): Promise<void> => {
    this.transcriptsDiscarded = true;
    this.transcriptsAllowed = false;
    const content = await readFile(this.filePath, 'utf8').catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      },
    );
    const retainedLines = content
      .split('\n')
      .filter((line) => line !== '')
      .filter((line) => {
        const event = JSON.parse(line) as Record<string, unknown>;
        return !(
          typeof event.type === 'string' && event.type.includes('transcript')
        );
      });
    if (retainedLines.length === 0) {
      await writeFile(this.filePath, '', 'utf8');
      return;
    }
    await writeFile(this.filePath, `${retainedLines.join('\n')}\n`, 'utf8');
  };
}
