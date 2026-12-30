import { describeSavedOutputs } from './describeSavedOutputs';

describe('describeSavedOutputs', () => {
  it.each([
    {
      name: 'reports both saved outputs',
      input: {
        recordingPath: '/tmp/meeting.mp4',
        recordingExists: true,
        transcriptPath: '/tmp/transcript.txt',
        transcriptExists: true,
      },
      expected: [
        'Recording file: /tmp/meeting.mp4',
        'Transcript file: /tmp/transcript.txt',
      ],
    },
    {
      name: 'reports a missing recording when its path is present',
      input: {
        recordingPath: '/tmp/meeting.mp4',
        recordingExists: false,
        transcriptPath: '/tmp/transcript.txt',
        transcriptExists: true,
      },
      expected: [
        'Recording file: not saved',
        'Transcript file: /tmp/transcript.txt',
      ],
    },
    {
      name: 'omits the recording when no recording path exists',
      input: {
        recordingPath: null,
        recordingExists: true,
        transcriptPath: '/tmp/transcript.txt',
        transcriptExists: false,
      },
      expected: ['Transcript file: not saved'],
    },
    {
      name: 'reports no output when recording and transcript were both refused',
      input: {
        recordingPath: null,
        recordingExists: false,
        transcriptPath: '/tmp/transcript.txt',
        transcriptExists: false,
      },
      expected: [],
    },
  ])('$name', ({ input, expected }) => {
    expect(describeSavedOutputs(input)).toEqual(expected);
  });
});
