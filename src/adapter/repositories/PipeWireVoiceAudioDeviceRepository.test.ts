import {
  parsePipeWireNodeNames,
  PipeWireVoiceAudioDeviceRepository,
} from './PipeWireVoiceAudioDeviceRepository';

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
    const repository = new PipeWireVoiceAudioDeviceRepository(
      async (command, args) => {
        calls.push({ command, args });
        return command === 'pw-dump'
          ? { exitCode: 0, stdout: '[]', stderr: '' }
          : { exitCode: 0, stdout: '', stderr: '' };
      },
    );
    await expect(repository.ensureVirtualDevices()).resolves.toEqual({
      speakerSinkName: 'meet_speaker',
      meetingAudioSourceName: 'meet_speaker_source',
      micSinkName: 'meet_mic',
      micCaptureSourceName: 'meet_mic_source',
    });
    expect(calls[0]).toEqual({ command: 'pw-dump', args: [] });
    expect(calls.filter(({ command }) => command === 'pw-cli')).toHaveLength(4);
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
        .filter(({ command }) => command === 'pw-link')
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
    const repository = new PipeWireVoiceAudioDeviceRepository(
      async (command) => {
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
          : { exitCode: 1, stdout: '', stderr: 'File exists' };
      },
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
    ]);
  });

  it('throws a pw-link error for failures other than File exists', async () => {
    const repository = new PipeWireVoiceAudioDeviceRepository(
      async (command) =>
        command === 'pw-dump'
          ? { exitCode: 0, stdout: '[]', stderr: '' }
          : { exitCode: 1, stdout: '', stderr: 'link unavailable' },
    );
    await expect(repository.ensureVirtualDevices()).rejects.toThrow(
      'pw-link failed: link unavailable',
    );
  });
});
