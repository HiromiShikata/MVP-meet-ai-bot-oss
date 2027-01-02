import { createWriteStream, rmSync, WriteStream } from 'fs';
import { TranscriptLine } from '../../domain/entities/TranscriptLine';
import { TranscriptRepository } from '../../domain/usecases/adapter-interfaces/TranscriptRepository';
import {
  OWNER_ONLY_FILE_MODE,
  prepareOwnerOnlyFileSync,
} from './ownerOnlyFileSystem';

export class FileTranscriptRepository implements TranscriptRepository {
  private readonly jsonlStream: WriteStream;
  private readonly textStream: WriteStream;
  private readonly transcriptStream: WriteStream | null;
  private discarded = false;

  constructor(
    private readonly jsonlPath: string,
    private readonly textPath: string,
    private readonly transcriptFilePath: string,
    private readonly options: {
      printUtterances: boolean;
      writeCaptionsToTranscript?: boolean;
    } = {
      printUtterances: true,
    },
  ) {
    const ownerOnlyStream = (path: string): WriteStream => {
      prepareOwnerOnlyFileSync(path);
      return createWriteStream(path, {
        flags: 'a',
        mode: OWNER_ONLY_FILE_MODE,
      });
    };
    this.jsonlStream = ownerOnlyStream(jsonlPath);
    this.textStream = ownerOnlyStream(textPath);
    this.transcriptStream =
      options.writeCaptionsToTranscript === false
        ? null
        : ownerOnlyStream(transcriptFilePath);
  }

  writeLine = (line: TranscriptLine): void => {
    if (this.discarded) return;
    const speakerLabel = line.speaker ? `${line.speaker}: ` : '';
    const humanReadable = `[${line.timestamp}] ${speakerLabel}${line.text}`;
    this.jsonlStream.write(`${JSON.stringify(line)}\n`);
    this.textStream.write(`${humanReadable}\n`);
    this.transcriptStream?.write(`${humanReadable}\n`);
    if (this.options.printUtterances)
      process.stdout.write(`${humanReadable}\n`);
  };

  event = (message: string): void => {
    if (this.discarded) return;
    const timestamp = new Date().toISOString();
    const record = { timestamp, type: 'event', text: message };
    this.jsonlStream.write(`${JSON.stringify(record)}\n`);
    this.textStream.write(`[${timestamp}] (event) ${message}\n`);
    if (this.options.printUtterances)
      process.stdout.write(`[${timestamp}] (event) ${message}\n`);
  };

  close = (): Promise<void> => (this.closing ??= this.endStreams());

  private closing: Promise<void> | null = null;

  private endStreams = async (): Promise<void> => {
    await new Promise<void>((resolve) => this.jsonlStream.end(resolve));
    await new Promise<void>((resolve) => this.textStream.end(resolve));
    await new Promise<void>((resolve) => {
      if (this.transcriptStream === null) resolve();
      else this.transcriptStream.end(resolve);
    });
  };

  discard = async (): Promise<void> => {
    if (this.discarded) return;
    this.discarded = true;
    await this.close();
    for (const path of [
      this.jsonlPath,
      this.textPath,
      this.transcriptFilePath,
    ]) {
      rmSync(path, { force: true });
    }
  };
}
