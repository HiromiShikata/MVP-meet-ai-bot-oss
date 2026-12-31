import {
  VoiceAnswerParticipantDecideUseCase,
  VoiceCaptionRow,
} from './VoiceAnswerParticipantDecideUseCase';
import { decideParticipantSpeakerName } from './VoiceAnswerParticipantDecideUseCase';

const internalSpeakerNames = ['Facilitator', 'Example Host'];
const externalSpeakerNames = ['Guest Taro'];

describe('VoiceAnswerParticipantDecideUseCase', () => {
  it.each([
    {
      name: 'chooses the only participant without a caption or active mark',
      participantNames: ['Guest Taro'],
      activeSpeakerNames: [],
      captionSpeakerName: null,
      expected: 'Guest Taro',
    },
    {
      name: 'chooses the participant marked active',
      participantNames: ['Guest Taro', 'Guest Hana'],
      activeSpeakerNames: ['Guest Hana'],
      captionSpeakerName: null,
      expected: 'Guest Hana',
    },
    {
      name: 'chooses the participant named by the caption',
      participantNames: ['Guest Taro', 'Guest Hana'],
      activeSpeakerNames: [],
      captionSpeakerName: 'Guest Taro',
      expected: 'Guest Taro',
    },
    {
      name: 'returns null when neither source decides among participants',
      participantNames: ['Guest Taro', 'Guest Hana'],
      activeSpeakerNames: [],
      captionSpeakerName: null,
      expected: null,
    },
  ])(
    '$name',
    ({
      participantNames,
      activeSpeakerNames,
      captionSpeakerName,
      expected,
    }) => {
      expect(
        decideParticipantSpeakerName({
          participantNames,
          activeSpeakerNames,
          captionSpeakerName,
        }),
      ).toBe(expected);
    },
  );

  it('attributes an answer by the caption row speaker against the internal and external name lists', async () => {
    const useCase = new VoiceAnswerParticipantDecideUseCase();
    const cases: {
      name: string;
      utterance: string;
      captionRows: VoiceCaptionRow[];
      internalNames: string[];
      externalNames: string[];
      expected: { participant: string; speakerName: string | null };
    }[] = [
      {
        name: 'a speaker named in the external list is external',
        utterance: 'はい',
        captionRows: [{ speaker: 'Guest Taro', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'external', speakerName: 'Guest Taro' },
      },
      {
        name: 'an external name differing only by a full-width space and case is external',
        utterance: 'はい',
        captionRows: [{ speaker: 'guest　taro', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'external', speakerName: 'guest　taro' },
      },
      {
        name: 'a tenant user name in the internal list is internal',
        utterance: 'はい',
        captionRows: [{ speaker: 'Example Host', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'internal', speakerName: 'Example Host' },
      },
      {
        name: 'the bot own name in the internal list is internal, so its own question is never consent',
        utterance: 'はい',
        captionRows: [{ speaker: 'Facilitator', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'internal', speakerName: 'Facilitator' },
      },
      {
        name: 'a tenant user name differing only by a full-width space is internal',
        utterance: 'はい',
        captionRows: [{ speaker: 'Example　Host', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'internal', speakerName: 'Example　Host' },
      },
      {
        name: 'a speaker in neither list is unidentified, never external',
        utterance: 'はい',
        captionRows: [{ speaker: '社内 太郎', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'a speaker named in both lists is unidentified',
        utterance: 'はい',
        captionRows: [{ speaker: 'Guest Taro', text: 'はい', atMs: 1500 }],
        internalNames: ['Guest Taro'],
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'an empty external list makes every speaker unidentified',
        utterance: 'はい',
        captionRows: [{ speaker: 'Guest Taro', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: [],
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'no caption row gives an unidentified answer',
        utterance: 'はい',
        captionRows: [],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'a caption row without a speaker gives an unidentified answer',
        utterance: 'はい',
        captionRows: [{ speaker: null, text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'a caption row with an empty speaker gives an unidentified answer',
        utterance: 'はい',
        captionRows: [{ speaker: '  ', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'two different speakers with the same answer text are unidentified',
        utterance: 'はい',
        captionRows: [
          { speaker: 'Guest Taro', text: 'はい', atMs: 1500 },
          { speaker: 'Facilitator', text: 'はい', atMs: 1600 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'a caption row outside the answer window is ignored',
        utterance: 'はい',
        captionRows: [{ speaker: 'Guest Taro', text: 'はい', atMs: 900 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'a caption row whose text does not carry the answer is ignored',
        utterance: 'はい',
        captionRows: [
          { speaker: 'Guest Taro', text: '録画の件です', atMs: 1500 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'an empty answer is unidentified',
        utterance: '  ',
        captionRows: [{ speaker: 'Guest Taro', text: 'はい', atMs: 1500 }],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
    ];
    for (const testCase of cases) {
      const decision = useCase.run({
        utterance: testCase.utterance,
        captionRows: testCase.captionRows,
        fromMs: 1000,
        toMs: 5000,
        internalSpeakerNames: testCase.internalNames,
        externalSpeakerNames: testCase.externalNames,
        externalGuestCount: 1,
        internalGuestNamesComplete: false,
      });
      expect({ name: testCase.name, ...decision }).toEqual({
        name: testCase.name,
        ...testCase.expected,
      });
    }
  });

  it('uses the named row when a speaker-less row is its caption twin within 2000 ms', () => {
    const useCase = new VoiceAnswerParticipantDecideUseCase();
    const cases: {
      name: string;
      captionRows: VoiceCaptionRow[];
      internalNames: string[];
      externalNames: string[];
      expected: { participant: string; speakerName: string | null };
    }[] = [
      {
        name: 'an external named row and its speaker-less twin are external',
        captionRows: [
          { speaker: 'Guest Taro', text: 'はい', atMs: 1500 },
          { speaker: null, text: 'はい', atMs: 1500 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'external', speakerName: 'Guest Taro' },
      },
      {
        name: 'an internal named row and its speaker-less twin are internal',
        captionRows: [
          { speaker: 'Facilitator', text: 'はい', atMs: 1500 },
          { speaker: null, text: 'はい', atMs: 1500 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'internal', speakerName: 'Facilitator' },
      },
      {
        name: 'a twin finalized 100 ms later is external',
        captionRows: [
          { speaker: 'Guest Taro', text: 'はい', atMs: 1500 },
          { speaker: null, text: 'はい', atMs: 1600 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'external', speakerName: 'Guest Taro' },
      },
      {
        name: 'a twin finalized exactly 2000 ms later is external',
        captionRows: [
          { speaker: 'Guest Taro', text: 'はい', atMs: 1500 },
          { speaker: null, text: 'はい', atMs: 3500 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'external', speakerName: 'Guest Taro' },
      },
      {
        name: 'a row finalized 2001 ms later is not a twin',
        captionRows: [
          { speaker: 'Guest Taro', text: 'はい', atMs: 1500 },
          { speaker: null, text: 'はい', atMs: 3501 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'unidentified', speakerName: null },
      },
      {
        name: 'a twin finalized exactly 2000 ms earlier is external',
        captionRows: [
          { speaker: 'Guest Taro', text: 'はい', atMs: 3000 },
          { speaker: null, text: 'はい', atMs: 1000 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'external', speakerName: 'Guest Taro' },
      },
      {
        name: 'a speaker-less row with different text is not a twin',
        captionRows: [
          { speaker: 'Guest Taro', text: 'はい', atMs: 1500 },
          { speaker: null, text: 'いいえ', atMs: 1500 },
        ],
        internalNames: internalSpeakerNames,
        externalNames: externalSpeakerNames,
        expected: { participant: 'external', speakerName: 'Guest Taro' },
      },
    ];
    for (const testCase of cases) {
      const decision = useCase.run({
        utterance: 'はい',
        captionRows: testCase.captionRows,
        fromMs: 1000,
        toMs: 5000,
        internalSpeakerNames: testCase.internalNames,
        externalSpeakerNames: testCase.externalNames,
        externalGuestCount: 1,
        internalGuestNamesComplete: false,
      });
      expect({ name: testCase.name, ...decision }).toEqual({
        name: testCase.name,
        ...testCase.expected,
      });
    }
  });
});
