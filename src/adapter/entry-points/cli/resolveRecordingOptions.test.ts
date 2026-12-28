import * as path from 'path';
import { resolveRecordingConfig } from './resolveRecordingOptions';

const environmentOf =
  (values: Record<string, string>) =>
  (name: string): string | null =>
    values[name] ?? null;

describe('resolveRecordingConfig', () => {
  const outDir = '/tmp/meet-out';
  const expectedOutputFilePath = path.resolve(outDir, 'meet-recording.mp4');

  it('returns null when neither the flag nor the environment variable is given', () => {
    expect(resolveRecordingConfig({}, environmentOf({}), outDir)).toBeNull();
  });

  it('returns null when the flag is explicitly false', () => {
    expect(
      resolveRecordingConfig({ record: 'false' }, environmentOf({}), outDir),
    ).toBeNull();
  });

  it('records with defaults when the flag is given without a value', () => {
    expect(
      resolveRecordingConfig({ record: true }, environmentOf({}), outDir),
    ).toEqual({
      outputFilePath: expectedOutputFilePath,
      aloneStopMs: 600000,
      hardStopAtMs: null,
    });
  });

  it.each<[string, string]>([
    ['true', 'true'],
    ['1', '1'],
    ['yes', 'yes'],
  ])('records when MEET_RECORD is %s', (_name, value) => {
    expect(
      resolveRecordingConfig({}, environmentOf({ MEET_RECORD: value }), outDir),
    ).toEqual({
      outputFilePath: expectedOutputFilePath,
      aloneStopMs: 600000,
      hardStopAtMs: null,
    });
  });

  it('does not record when MEET_RECORD is false', () => {
    expect(
      resolveRecordingConfig(
        {},
        environmentOf({ MEET_RECORD: 'false' }),
        outDir,
      ),
    ).toBeNull();
  });

  it('throws when MEET_RECORD is not a boolean', () => {
    expect(() =>
      resolveRecordingConfig(
        {},
        environmentOf({ MEET_RECORD: 'maybe' }),
        outDir,
      ),
    ).toThrow(Error);
  });

  it('resolves the output path against the output directory', () => {
    const config = resolveRecordingConfig(
      { record: true },
      environmentOf({}),
      'relative/out',
    );
    expect(config?.outputFilePath).toBe(
      path.resolve('relative/out', 'meet-recording.mp4'),
    );
  });

  it.each<[string, string, number]>([
    ['1', '1', 60000],
    ['10', '10', 600000],
    ['45', '45', 2700000],
  ])('converts the alone stop minutes flag %s to ms', (_name, value, ms) => {
    const config = resolveRecordingConfig(
      { record: true, 'record-alone-stop-minutes': value },
      environmentOf({}),
      outDir,
    );
    expect(config?.aloneStopMs).toBe(ms);
  });

  it('reads the alone stop minutes from the environment', () => {
    const config = resolveRecordingConfig(
      { record: true },
      environmentOf({ MEET_RECORD_ALONE_STOP_MINUTES: '3' }),
      outDir,
    );
    expect(config?.aloneStopMs).toBe(180000);
  });

  it('prefers the flag over the environment for alone stop minutes', () => {
    const config = resolveRecordingConfig(
      { record: true, 'record-alone-stop-minutes': '2' },
      environmentOf({ MEET_RECORD_ALONE_STOP_MINUTES: '30' }),
      outDir,
    );
    expect(config?.aloneStopMs).toBe(120000);
  });

  it.each<[string, string | boolean]>([
    ['zero', '0'],
    ['negative', '-5'],
    ['decimal', '1.5'],
    ['text', 'abc'],
    ['empty', ''],
    ['flag without value', true],
  ])('throws naming the option for %s alone stop minutes', (_name, value) => {
    expect(() =>
      resolveRecordingConfig(
        { record: true, 'record-alone-stop-minutes': value },
        environmentOf({}),
        outDir,
      ),
    ).toThrow(/record-alone-stop-minutes/i);
  });

  it('throws for an invalid alone stop minutes environment variable', () => {
    expect(() =>
      resolveRecordingConfig(
        { record: true },
        environmentOf({ MEET_RECORD_ALONE_STOP_MINUTES: '0' }),
        outDir,
      ),
    ).toThrow(/ALONE_STOP_MINUTES|alone-stop-minutes/i);
  });

  it.each<[string, string]>([
    ['Z timestamp', '2026-12-10T09:30:00Z'],
    ['positive offset', '2026-12-10T18:30:00+09:00'],
    ['negative offset', '2026-12-10T04:30:00-05:00'],
  ])('parses the hard stop flag as ISO 8601 with %s', (_name, value) => {
    const config = resolveRecordingConfig(
      { record: true, 'record-hard-stop-at': value },
      environmentOf({}),
      outDir,
    );
    expect(config?.hardStopAtMs).toBe(Date.parse('2026-12-10T09:30:00Z'));
  });

  it('reads the hard stop from the environment', () => {
    const config = resolveRecordingConfig(
      { record: true },
      environmentOf({ MEET_RECORD_HARD_STOP_AT: '2026-12-10T09:30:00Z' }),
      outDir,
    );
    expect(config?.hardStopAtMs).toBe(Date.parse('2026-12-10T09:30:00Z'));
  });

  it('prefers the flag over the environment for the hard stop', () => {
    const config = resolveRecordingConfig(
      { record: true, 'record-hard-stop-at': '2026-12-10T09:30:00Z' },
      environmentOf({ MEET_RECORD_HARD_STOP_AT: '2027-01-01T00:00:00Z' }),
      outDir,
    );
    expect(config?.hardStopAtMs).toBe(Date.parse('2026-12-10T09:30:00Z'));
  });

  it.each<[string, string | boolean]>([
    ['garbage', 'tomorrow'],
    ['empty', ''],
    ['flag without value', true],
  ])('throws naming the option for %s hard stop', (_name, value) => {
    expect(() =>
      resolveRecordingConfig(
        { record: true, 'record-hard-stop-at': value },
        environmentOf({}),
        outDir,
      ),
    ).toThrow(/record-hard-stop-at/i);
  });

  it('throws for an unparsable hard stop environment variable', () => {
    expect(() =>
      resolveRecordingConfig(
        { record: true },
        environmentOf({ MEET_RECORD_HARD_STOP_AT: 'nonsense' }),
        outDir,
      ),
    ).toThrow(/HARD_STOP_AT|hard-stop-at/i);
  });
});
