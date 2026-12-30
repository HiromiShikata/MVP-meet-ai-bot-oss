import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileVoiceSessionEventRepository } from './FileVoiceSessionEventRepository';

describe('FileVoiceSessionEventRepository', () => {
  it('keeps usage and errors before consent but never writes transcript text', async () => {
    const outputDirectory = mkdtempSync(
      join(tmpdir(), 'voice-session-events-'),
    );
    const filePath = join(outputDirectory, 'voice-session-events.jsonl');
    try {
      const repository = new FileVoiceSessionEventRepository(filePath);
      repository.append({ type: 'usage', usageSeconds: 12 });
      repository.append({
        type: 'transport-transcript',
        text: 'secret before consent',
      });
      repository.append({ type: 'error', message: 'ffmpeg failed' });

      const lines = readFileSync(filePath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(lines).toEqual([
        { type: 'usage', usageSeconds: 12 },
        { type: 'error', message: 'ffmpeg failed' },
      ]);
      expect(readFileSync(filePath, 'utf8')).not.toContain(
        'secret before consent',
      );
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true });
    }
  });

  it('allows transcript events after consent and removes all transcript text on discard while preserving usage and errors', async () => {
    const outputDirectory = mkdtempSync(
      join(tmpdir(), 'voice-session-events-'),
    );
    const filePath = join(outputDirectory, 'voice-session-events.jsonl');
    try {
      const repository = new FileVoiceSessionEventRepository(filePath);
      repository.append({ type: 'usage', usageSeconds: 24 });
      repository.allowTranscripts();
      repository.append({
        type: 'transport-transcript',
        text: 'approved transcript',
      });
      repository.append({ type: 'error', message: 'late error' });
      await repository.discardTranscripts();

      expect(existsSync(filePath)).toBe(true);
      const retained = readFileSync(filePath, 'utf8');
      expect(retained).toContain('usageSeconds');
      expect(retained).toContain('late error');
      expect(retained).not.toContain('approved transcript');
      expect(retained).not.toContain('transport-transcript');
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true });
    }
  });
});
