import { VoiceConsentAnswer } from '../entities/VoiceConsentAnswer';
import { classifyConsentAnswer } from './VoiceConsentAnswerClassifyUseCase';

describe('classifyConsentAnswer', () => {
  it.each<{
    utterance: string;
    recording: VoiceConsentAnswer['recording'];
    transcription: VoiceConsentAnswer['transcription'];
  }>([
    {
      utterance: 'はい、録画して大丈夫です。お願いします',
      recording: 'ok',
      transcription: 'ok',
    },
    {
      utterance: 'いえ、録画は結構です',
      recording: 'refused',
      transcription: 'unclear',
    },
    {
      utterance: 'いいえ、録画も文字起こしも結構です',
      recording: 'refused',
      transcription: 'refused',
    },
    {
      utterance: '録画も文字起こしも結構です',
      recording: 'refused',
      transcription: 'refused',
    },
    {
      utterance: '録画はちょっと',
      recording: 'refused',
      transcription: 'unclear',
    },
    {
      utterance: '録画はなしで、文字起こしだけお願いします',
      recording: 'refused',
      transcription: 'ok',
    },
    { utterance: '結構です', recording: 'unclear', transcription: 'unclear' },
    { utterance: '大丈夫です', recording: 'unclear', transcription: 'unclear' },
    {
      utterance: '何に使うんですか',
      recording: 'unclear',
      transcription: 'unclear',
    },
  ])(
    'classifies the complete answer: $utterance',
    ({ utterance, recording, transcription }) => {
      expect(
        classifyConsentAnswer(utterance, 'recording-and-transcription'),
      ).toEqual({
        recording,
        transcription,
      });
    },
  );

  it.each([
    'いえ、録画は結構です',
    'いや、録画は結構です',
    'いえいえ、録画は結構です',
  ])('treats %s as a refusal of recording', (utterance) => {
    expect(
      classifyConsentAnswer(utterance, 'recording-and-transcription').recording,
    ).toBe('refused');
  });

  it('classifies a bare refusal as refusal for the transcription question', () => {
    expect(classifyConsentAnswer('いいえ', 'transcription')).toEqual({
      recording: 'unclear',
      transcription: 'refused',
    });
  });

  it.each(['いいえ', '録画は結構です'])(
    'leaves transcription undecided for a recording-only refusal: %s',
    (utterance) => {
      expect(
        classifyConsentAnswer(utterance, 'recording-and-transcription'),
      ).toEqual({ recording: 'refused', transcription: 'unclear' });
    },
  );
});

describe('classifyConsentAnswer realistic phrasings', () => {
  it.each<{
    utterance: string;
    question: 'recording-and-transcription' | 'transcription';
    recording: VoiceConsentAnswer['recording'];
    transcription: VoiceConsentAnswer['transcription'];
  }>([
    {
      utterance: 'はい、お願いします',
      question: 'recording-and-transcription',
      recording: 'ok',
      transcription: 'ok',
    },
    {
      utterance: '録画は控えていただけますか',
      question: 'recording-and-transcription',
      recording: 'refused',
      transcription: 'unclear',
    },
    {
      utterance: '文字起こしだけなら大丈夫です',
      question: 'recording-and-transcription',
      recording: 'refused',
      transcription: 'ok',
    },
    {
      utterance: '録画も文字起こしも結構です',
      question: 'recording-and-transcription',
      recording: 'refused',
      transcription: 'refused',
    },
    {
      utterance: 'はい、文字起こしはお願いします',
      question: 'transcription',
      recording: 'unclear',
      transcription: 'ok',
    },
    {
      utterance: '録画だけお願いします',
      question: 'recording-and-transcription',
      recording: 'ok',
      transcription: 'unclear',
    },
    {
      utterance: '録画は大丈夫です',
      question: 'recording-and-transcription',
      recording: 'ok',
      transcription: 'unclear',
    },
    {
      utterance: '録画はOKですが文字起こしはだめです',
      question: 'recording-and-transcription',
      recording: 'ok',
      transcription: 'refused',
    },
    {
      utterance: '文字起こしは控えていただけますか',
      question: 'transcription',
      recording: 'unclear',
      transcription: 'refused',
    },
  ])(
    '$utterance ($question) -> recording $recording, transcription $transcription',
    ({ utterance, question, recording, transcription }) => {
      expect(classifyConsentAnswer(utterance, question)).toEqual({
        recording,
        transcription,
      });
    },
  );
});
