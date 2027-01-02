import { VoiceConsentAnswer } from '../entities/VoiceConsentAnswer';
import { VoiceConsentQuestion } from '../entities/VoiceConsentRecord';

const normalize = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[\s、。,.!！?？]/g, '')
    .toLowerCase();

const isYesTakenBack = (text: string): boolean =>
  /^(はい|ええ|うん)(?!.*録画).*((いや|いいえ|いえ|やっぱ|やはり).*(結構(です)?|(だめ|駄目|ダメ|不要|無理|嫌)(です)?|なし(です|で(お願いします)?)?|遠慮し(ます|ておきます)|やめ(ます|て(ください|おきます)?|ときます)|しないで(ください)?|困ります)|(いや|いいえ|いえ)(です)?)$/.test(
    text,
  );

export const classifyConsentAnswer = (
  utterance: string,
  question: VoiceConsentQuestion,
): VoiceConsentAnswer => {
  const text = normalize(utterance);
  const yesTakenBack = isYesTakenBack(text);
  const refusal =
    /^(いえ|いいえ|いや|いえいえ|no|nope)/i.test(text) || yesTakenBack;
  const clearYes = /^(はい|ええ|うん|yes|ok|オーケー)$/i.test(text);
  const recordingRefused =
    refusal ||
    /^(だめ|ダメ|駄目|不可|拒否|無理|nope|no)$|録画.{0,8}(結構|なし|ちょっと|だめ|不要|しない|無理|嫌|困|勘弁|遠慮|避け|控え|できません)|文字起こし(だけ|のみ)/i.test(
      text,
    );
  const bareRefusal = /^(だめ|ダメ|駄目|不可|拒否|無理)$/i.test(text);
  const transcriptionRefused =
    (/録画.{0,8}(も|と).{0,8}(文字起こし|録音|議事録)/.test(text) &&
      /録画.{0,12}(結構|なし|不要|しない|無理|嫌|困|勘弁|遠慮)/.test(text)) ||
    /文字起こし.{0,12}(結構|なし|不要|しない|無理|嫌|困|勘弁|遠慮|控え|避け|だめ|ダメ|駄目|不可|拒否|いりませ|いらない)/.test(
      text,
    );
  const namesRecording = /録画/.test(text);
  const namesTranscription = /文字起こし|議事録|録音/.test(text);
  const plainApproval =
    !namesRecording &&
    !namesTranscription &&
    /^(大丈夫です|いいです|よろしいです|お願いします)$/.test(text);
  const recordingApproved =
    (clearYes ||
      plainApproval ||
      /^(はい|ええ|うん).*(いいよ|いいです|よい|良い|よろしい|どうぞ|お願い|オーケー|ok|okay|了解)/i.test(
        text,
      ) ||
      /録画.{0,12}(大丈夫|お願いします|して|どうぞ|許可|よい|良い|ok|オーケー)/i.test(
        text,
      )) &&
    !recordingRefused;
  const recordingOnly =
    /録画.{0,6}(だけ|のみ)/.test(text) ||
    (namesRecording &&
      !namesTranscription &&
      !/^(はい|ええ|うん)/.test(text) &&
      recordingApproved);
  const transcriptionApproved =
    /文字起こし.{0,12}(大丈夫|お願いします|して|どうぞ|許可|よい|良い|ok|オーケー)/i.test(
      text,
    ) &&
    !transcriptionRefused &&
    !yesTakenBack;
  if (question === 'transcription') {
    return {
      recording: 'unclear',
      transcription:
        transcriptionRefused || bareRefusal || refusal
          ? 'refused'
          : transcriptionApproved ||
              (/^(はい|ええ|うん)/.test(text) && !recordingRefused)
            ? 'ok'
            : 'unclear',
    };
  }
  return {
    recording: recordingRefused
      ? 'refused'
      : recordingApproved
        ? 'ok'
        : 'unclear',
    transcription: transcriptionRefused
      ? 'refused'
      : transcriptionApproved || (recordingApproved && !recordingOnly)
        ? 'ok'
        : 'unclear',
  };
};

export const combinedConsentReply = (
  answer: VoiceConsentAnswer,
): VoiceConsentAnswer['recording'] => {
  if (answer.recording === 'refused' || answer.transcription === 'refused')
    return 'refused';
  if (answer.recording === 'ok' && answer.transcription === 'ok') return 'ok';
  return 'unclear';
};
