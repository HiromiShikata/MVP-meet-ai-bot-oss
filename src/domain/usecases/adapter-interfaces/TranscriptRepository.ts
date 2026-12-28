import { TranscriptLine } from '../../entities/TranscriptLine';

export interface TranscriptRepository {
  writeLine: (line: TranscriptLine) => void;
  event: (message: string) => void;
}
