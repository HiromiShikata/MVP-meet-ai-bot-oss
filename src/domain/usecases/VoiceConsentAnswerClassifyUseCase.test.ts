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
    { utterance: '大丈夫です', recording: 'ok', transcription: 'ok' },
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

  it.each<{
    utterance: string;
    question: 'recording-and-transcription' | 'transcription';
    answer: VoiceConsentAnswer;
  }>([
    ...[
      'はい、いや、やっぱり結構です',
      'はいいや、やっぱり結構です',
      'はい、お願いします。いや、やっぱり結構です',
      'はい、やっぱりだめです',
      'はい、いいえ',
      'はい、やっぱりやめておきます',
    ].flatMap((utterance) => [
      {
        utterance,
        question: 'recording-and-transcription' as const,
        answer: { recording: 'refused', transcription: 'unclear' } as const,
      },
      {
        utterance,
        question: 'transcription' as const,
        answer: { recording: 'unclear', transcription: 'refused' } as const,
      },
    ]),
    {
      utterance: 'はい、やっぱり録画もお願いします',
      question: 'recording-and-transcription',
      answer: { recording: 'ok', transcription: 'ok' },
    },
    {
      utterance: 'はい、いやあ、結構いいですね',
      question: 'recording-and-transcription',
      answer: { recording: 'ok', transcription: 'ok' },
    },
  ])(
    'classifies a complete answer when a yes is taken back: $utterance ($question)',
    ({ utterance, question, answer }) => {
      expect(classifyConsentAnswer(utterance, question)).toEqual(answer);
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

describe('classifyConsentAnswer recording-only approvals', () => {
  it.each([
    '録画してください',
    '録画してお願いします',
    '録画大丈夫です',
    '録画OKです',
    '録画お願いします',
    '録画だけお願いします',
    '録画は大丈夫です',
    '録画して大丈夫です。お願いします',
    '録画しても大丈夫です',
  ])(
    'grants recording only and leaves transcription undecided: %s',
    (utterance) => {
      expect(
        classifyConsentAnswer(utterance, 'recording-and-transcription'),
      ).toEqual({ recording: 'ok', transcription: 'unclear' });
    },
  );

  it.each([
    'はい',
    'はい、お願いします',
    '大丈夫です',
    '録画と文字起こしどちらも大丈夫です',
    '録画も文字起こしも大丈夫です',
  ])('grants both for a plain or complete approval: %s', (utterance) => {
    expect(
      classifyConsentAnswer(utterance, 'recording-and-transcription'),
    ).toEqual({ recording: 'ok', transcription: 'ok' });
  });

  it('keeps a refusal of transcription from the recording-only approval', () => {
    expect(
      classifyConsentAnswer(
        '録画は大丈夫です。文字起こしはいりません',
        'recording-and-transcription',
      ),
    ).toEqual({ recording: 'ok', transcription: 'refused' });
  });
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
