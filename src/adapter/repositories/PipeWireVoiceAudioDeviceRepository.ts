import {
  VoiceAudioDeviceRepository,
  VoiceAudioDevices,
} from '../../domain/usecases/adapter-interfaces/VoiceAudioDeviceRepository';
import { Sleeper } from '../../domain/usecases/adapter-interfaces/Sleeper';

export const parsePipeWireNodeNames = (pwDumpJson: string): string[] => {
  const entries: unknown = JSON.parse(pwDumpJson);
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      (entry as { type?: unknown }).type !== 'PipeWire:Interface:Node'
    )
      return [];
    const props = (entry as { info?: { props?: Record<string, unknown> } }).info
      ?.props;
    const nodeName = props?.['node.name'];
    return typeof nodeName === 'string' ? [nodeName] : [];
  });
};

export class PipeWireVoiceAudioDeviceRepository implements VoiceAudioDeviceRepository {
  constructor(
    readonly runCommand: (
      command: string,
      args: string[],
    ) => Promise<{ exitCode: number; stdout: string; stderr: string }>,
    readonly sleeper: Sleeper,
    readonly readNowMilliseconds: () => number,
  ) {}

  private waitForPorts = async (
    requiredPorts: string[],
    creationFailures: string[],
  ) => {
    const startedAtMilliseconds = this.readNowMilliseconds();
    while (true) {
      const result = await this.runCommand('pw-link', ['--output', '--input']);
      if (result.exitCode !== 0) {
        throw new Error(
          [`pw-link failed: ${result.stderr}`, ...creationFailures].join('\n'),
        );
      }
      const availablePorts = new Set(
        result.stdout
          .split(/\r?\n/)
          .map((port) => port.trim())
          .filter((port) => port !== ''),
      );
      const missingPorts = requiredPorts.filter(
        (port) => !availablePorts.has(port),
      );
      if (missingPorts.length === 0) return;
      if (this.readNowMilliseconds() - startedAtMilliseconds >= 10000) {
        throw new Error(
          [
            `PipeWire ports did not appear within 10 seconds: ${missingPorts.join(', ')}`,
            ...creationFailures,
          ].join('\n'),
        );
      }
      await this.sleeper.sleep(100);
    }
  };

  ensureVirtualDevices = async (): Promise<VoiceAudioDevices> => {
    const dump = await this.runCommand('pw-dump', []);
    if (dump.exitCode !== 0) {
      throw new Error(`pw-dump failed: ${dump.stderr}`);
    }
    const names = parsePipeWireNodeNames(dump.stdout);
    const devices = [
      ['meet_speaker', 'Audio/Sink'],
      ['meet_speaker_source', 'Audio/Source/Virtual'],
      ['meet_mic', 'Audio/Sink'],
      ['meet_mic_source', 'Audio/Source/Virtual'],
    ] as const;
    const creationFailures: string[] = [];
    for (const [name, mediaClass] of devices) {
      if (names.includes(name)) continue;
      const result = await this.runCommand('pw-cli', [
        'create-node',
        'adapter',
        `{ factory.name=support.null-audio-sink node.name=${name} media.class=${mediaClass} object.linger=true audio.position=[ FL FR ] node.description=${name} }`,
      ]);
      if (result.exitCode !== 0) {
        creationFailures.push(`pw-cli failed: ${result.stderr} (${name})`);
      }
    }
    const links = [
      ['meet_speaker:monitor_FL', 'meet_speaker_source:input_FL'],
      ['meet_speaker:monitor_FR', 'meet_speaker_source:input_FR'],
      ['meet_mic:monitor_FL', 'meet_mic_source:input_FL'],
      ['meet_mic:monitor_FR', 'meet_mic_source:input_FR'],
    ] as const;
    await this.waitForPorts(
      links.flatMap((link) => link),
      creationFailures,
    );
    for (const args of links) {
      const result = await this.runCommand('pw-link', [...args]);
      if (result.exitCode !== 0 && !result.stderr.includes('File exists')) {
        throw new Error(
          [`pw-link failed: ${result.stderr}`, ...creationFailures].join('\n'),
        );
      }
    }
    if (creationFailures.length) throw new Error(creationFailures.join('\n'));
    return {
      speakerSinkName: 'meet_speaker',
      meetingAudioSourceName: 'meet_speaker_source',
      micSinkName: 'meet_mic',
      micCaptureSourceName: 'meet_mic_source',
    };
  };
}
