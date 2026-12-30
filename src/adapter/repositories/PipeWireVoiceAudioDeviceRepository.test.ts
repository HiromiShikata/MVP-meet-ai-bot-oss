import {
  parsePipeWireNodeNames,
  PipeWireVoiceAudioDeviceRepository,
} from './PipeWireVoiceAudioDeviceRepository';
import type { Sleeper } from '../../domain/usecases/adapter-interfaces/Sleeper';

type CommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

type CommandRunner = (
  command: string,
  args: string[],
) => Promise<CommandResult>;

const allPorts = [
  'meet_speaker:monitor_FL',
  'meet_speaker_source:input_FL',
  'meet_speaker:monitor_FR',
  'meet_speaker_source:input_FR',
  'meet_mic:monitor_FL',
  'meet_mic_source:input_FL',
  'meet_mic:monitor_FR',
  'meet_mic_source:input_FR',
];

const portListing = (ports: string[]): string =>
  ports.map((port) => `  ${port}  `).join('\n');

const createFakeSleeper = (readNowMilliseconds: () => number) => {
  let nowMilliseconds = readNowMilliseconds();
  const sleeper: Sleeper = {
    sleep: async (milliseconds) => {
      nowMilliseconds += milliseconds;
    },
  };
  return {
    sleeper,
    readNowMilliseconds: () => nowMilliseconds,
  };
};

const createRepository = (
  runCommand: CommandRunner,
  sleeper: Sleeper,
  readNowMilliseconds: () => number,
) =>
  new (
    PipeWireVoiceAudioDeviceRepository as unknown as new (
      runCommand: CommandRunner,
      sleeper: Sleeper,
      readNowMilliseconds: () => number,
    ) => PipeWireVoiceAudioDeviceRepository
  )(runCommand, sleeper, readNowMilliseconds);

describe('parsePipeWireNodeNames', () => {
  it('returns names from PipeWire node entries only', () => {
    expect(
      parsePipeWireNodeNames(
        JSON.stringify([
          {
            type: 'PipeWire:Interface:Node',
            info: { props: { 'node.name': 'meet_speaker' } },
          },
          {
            type: 'PipeWire:Interface:Link',
            info: { props: { 'node.name': 'ignored-link' } },
          },
          {
            type: 'PipeWire:Interface:Node',
            info: { props: { 'node.name': 'meet_mic' } },
          },
        ]),
      ),
    ).toEqual(['meet_speaker', 'meet_mic']);
  });

  it('throws on invalid PipeWire JSON', () => {
    expect(() => parsePipeWireNodeNames('{invalid')).toThrow(Error);
  });
});

describe('PipeWireVoiceAudioDeviceRepository', () => {
  it('creates missing virtual devices with their required classes and links all channels', async () => {
    const calls: { command: string; args: string[] }[] = [];
    const fakeSleeper = createFakeSleeper(() => 0);
    const repository = createRepository(
      async (command, args) => {
        calls.push({ command, args });
        return command === 'pw-dump'
          ? { exitCode: 0, stdout: '[]', stderr: '' }
          : command === 'pw-link' && args[0] === '--output'
            ? { exitCode: 0, stdout: portListing(allPorts), stderr: '' }
            : { exitCode: 0, stdout: '', stderr: '' };
      },
      fakeSleeper.sleeper,
      fakeSleeper.readNowMilliseconds,
    );
    await expect(repository.ensureVirtualDevices()).resolves.toEqual({
      speakerSinkName: 'meet_speaker',
      meetingAudioSourceName: 'meet_speaker_source',
      micSinkName: 'meet_mic',
      micCaptureSourceName: 'meet_mic_source',
    });
    expect(calls[0]).toEqual({ command: 'pw-dump', args: [] });
    expect(calls.filter(({ command }) => command === 'pw-cli')).toHaveLength(4);
    expect(fakeSleeper.readNowMilliseconds()).toBe(0);
    expect(
      calls
        .filter(({ command }) => command === 'pw-cli')
        .map(({ args }) => args[2]),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'node.name=meet_speaker media.class=Audio/Sink',
        ),
        expect.stringContaining(
          'node.name=meet_speaker_source media.class=Audio/Source/Virtual',
        ),
        expect.stringContaining('node.name=meet_mic media.class=Audio/Sink'),
        expect.stringContaining(
          'node.name=meet_mic_source media.class=Audio/Source/Virtual',
        ),
      ]),
    );
    expect(
      calls
        .filter(
          ({ command, args }) =>
            command === 'pw-link' && args[0] !== '--output',
        )
        .map(({ args }) => args),
    ).toEqual([
      ['meet_speaker:monitor_FL', 'meet_speaker_source:input_FL'],
      ['meet_speaker:monitor_FR', 'meet_speaker_source:input_FR'],
      ['meet_mic:monitor_FL', 'meet_mic_source:input_FL'],
      ['meet_mic:monitor_FR', 'meet_mic_source:input_FR'],
    ]);
  });

  it('links existing nodes and ignores only File exists link failures', async () => {
    const calls: string[] = [];
    const fakeSleeper = createFakeSleeper(() => 0);
    const repository = createRepository(
      async (command, args) => {
        calls.push(command);
        return command === 'pw-dump'
          ? {
              exitCode: 0,
              stdout: JSON.stringify([
                {
                  type: 'PipeWire:Interface:Node',
                  info: { props: { 'node.name': 'meet_speaker' } },
                },
                {
                  type: 'PipeWire:Interface:Node',
                  info: { props: { 'node.name': 'meet_speaker_source' } },
                },
                {
                  type: 'PipeWire:Interface:Node',
                  info: { props: { 'node.name': 'meet_mic' } },
                },
                {
                  type: 'PipeWire:Interface:Node',
                  info: { props: { 'node.name': 'meet_mic_source' } },
                },
              ]),
              stderr: '',
            }
          : command === 'pw-link' && args[0] === '--output'
            ? { exitCode: 0, stdout: portListing(allPorts), stderr: '' }
            : { exitCode: 1, stdout: '', stderr: 'File exists' };
      },
      fakeSleeper.sleeper,
      fakeSleeper.readNowMilliseconds,
    );
    await expect(repository.ensureVirtualDevices()).resolves.toEqual({
      speakerSinkName: 'meet_speaker',
      meetingAudioSourceName: 'meet_speaker_source',
      micSinkName: 'meet_mic',
      micCaptureSourceName: 'meet_mic_source',
    });
    expect(calls).toEqual([
      'pw-dump',
      'pw-link',
      'pw-link',
      'pw-link',
      'pw-link',
      'pw-link',
    ]);
    expect(fakeSleeper.readNowMilliseconds()).toBe(0);
  });

  it('throws a pw-link error for failures other than File exists', async () => {
    const fakeSleeper = createFakeSleeper(() => 0);
    const repository = createRepository(
      async (command, args) =>
        command === 'pw-dump'
          ? { exitCode: 0, stdout: '[]', stderr: '' }
          : command === 'pw-link' && args[0] === '--output'
            ? { exitCode: 1, stdout: '', stderr: 'link unavailable' }
            : { exitCode: 1, stdout: '', stderr: 'link unavailable' },
      fakeSleeper.sleeper,
      fakeSleeper.readNowMilliseconds,
    );
    await expect(repository.ensureVirtualDevices()).rejects.toThrow(
      'pw-link failed: link unavailable',
    );
  });

  it('waits for all linked ports before creating links', async () => {
    const fakeSleeper = createFakeSleeper(() => 0);
    const listings = [allPorts.slice(0, 6), allPorts.slice(0, 7), allPorts];
    let listingIndex = 0;
    const calls: { command: string; args: string[] }[] = [];
    const repository = createRepository(
      async (command, args) => {
        calls.push({ command, args });
        if (command === 'pw-dump') {
          return { exitCode: 0, stdout: '[]', stderr: '' };
        }
        if (command === 'pw-cli') {
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        if (args[0] === '--output') {
          return {
            exitCode: 0,
            stdout: portListing(listings[listingIndex++]),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      fakeSleeper.sleeper,
      fakeSleeper.readNowMilliseconds,
    );

    await expect(repository.ensureVirtualDevices()).resolves.toBeDefined();
    expect(
      calls.filter(
        ({ command, args }) => command === 'pw-link' && args[0] === '--output',
      ),
    ).toHaveLength(3);
    expect(
      calls.filter(
        ({ command, args }) => command === 'pw-link' && args[0] === '--output',
      )[0].args,
    ).toEqual(['--output', '--input']);
    expect(calls.filter(({ command }) => command === 'pw-link')).toHaveLength(
      7,
    );
    expect(fakeSleeper.readNowMilliseconds()).toBe(200);
  });

  it('fails after ten seconds with every missing port and creation failure', async () => {
    const fakeSleeper = createFakeSleeper(() => 0);
    const repository = createRepository(
      async (command, args) => {
        if (command === 'pw-dump') {
          return { exitCode: 0, stdout: '[]', stderr: '' };
        }
        if (command === 'pw-cli' && args[2].includes('meet_mic_source')) {
          return { exitCode: 1, stdout: '', stderr: 'creation unavailable' };
        }
        if (command === 'pw-link' && args[0] === '--output') {
          return {
            exitCode: 0,
            stdout: portListing(allPorts.slice(0, 6)),
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      fakeSleeper.sleeper,
      fakeSleeper.readNowMilliseconds,
    );

    await expect(repository.ensureVirtualDevices()).rejects.toThrow(
      'PipeWire ports did not appear within 10 seconds: meet_mic:monitor_FR, meet_mic_source:input_FR\npw-cli failed: creation unavailable (meet_mic_source)',
    );
    expect(fakeSleeper.readNowMilliseconds()).toBe(10000);
  });
});
