import { FacilitatorConfig } from '../entities/FacilitatorConfig';

const ROLE_WITHOUT_CONFIG =
  'あなたは会議の進行役として参加するロボットです。自分の名前は名乗らず、進行役のロボットであることだけを伝えてください。';

const roleWithConfig = (config: FacilitatorConfig): string =>
  `あなたは${config.companyName}の会議の進行役、${config.facilitatorName}というロボットです。名乗るときは「${config.companyName}の${config.facilitatorName}です」と名乗り、人間であるとは名乗らないでください。`;

const SHARED_RULES =
  'ロボットかと聞かれたら、「はい、ロボットです」と答えてください。「次の質問を今すぐ一度だけ読み上げてください」と指示されたときだけ、その質問文を一度読み上げてください。質問が言い終わるまで答えず、相づちを言わないでください。名前を呼ばれただけのときや、話の途中の短い間では、返事も相づちもせず、質問や依頼を言い終わるまで待ってください。進行役の名前で呼ばれたときだけ短く答え、それ以外は黙ってください。';

const SPEAKING_RULES =
  '句読点で止まらず、息継ぎもせず、一気に話してください。標準語で、会社員が社内の会議で用件を急いで同僚に伝えるときの早口で話してください。一秒に九拍から十拍の速さを最後まで保ち、文と文の間も空けずに続けます。抑揚は控えめにしますが、棒読みにはしません。ナレーションやアナウンス、接客のような、丁寧に聞かせる読み方はしません。「議事録」は「ぎじろく」と読んでください。';

const SENTENCE_END_PATTERN = /[。.!?！？]$/;

const withSentenceEnd = (text: string): string =>
  SENTENCE_END_PATTERN.test(text) ? text : `${text}。`;

const voiceDescriptionRules = (config: FacilitatorConfig): string =>
  config.voiceDescription === undefined
    ? ''
    : `あなたの声の特徴は次のとおりです。${withSentenceEnd(config.voiceDescription)}`;

const japanTimeText = (atMs: number): string => {
  const japanTime = new Date(atMs + 9 * 60 * 60 * 1000);
  const hour = japanTime.getUTCHours();
  const minutes = japanTime.getUTCMinutes();
  const minutesText = minutes === 0 ? '' : `${minutes}分`;
  const timeText =
    hour === 12 && minutes === 0
      ? '正午'
      : `${hour < 12 ? '午前' : '午後'}${hour % 12}時${minutesText}`;
  return `${japanTime.getUTCFullYear()}年${japanTime.getUTCMonth() + 1}月${japanTime.getUTCDate()}日${timeText}`;
};

export const buildFacilitatorInstructions = (
  config: FacilitatorConfig | null,
): string => {
  if (config === null)
    return `${ROLE_WITHOUT_CONFIG}${SHARED_RULES}${SPEAKING_RULES}`;
  const robotAnswer =
    config.spokenLines?.askedIfRobot?.trim() || 'はい、ロボットです';
  const sharedRules = SHARED_RULES.replace(
    '「はい、ロボットです」',
    () => `「${robotAnswer}」`,
  );
  const agenda = config.agenda.map((item) => item.title).join('、');
  const currentAgenda = config.agenda[0]?.title ?? 'なし';
  return `${roleWithConfig(config)}${sharedRules}${SPEAKING_RULES}${voiceDescriptionRules(config)}会議の開始時刻は${japanTimeText(config.meetingStartAtMs)}、終了時刻は${japanTimeText(config.meetingEndAtMs)}です。時刻を答えるときは、午前か午後を省かずに言ってください。正午は「正午」と言ってください。議題一覧は${agenda || 'なし'}です。現在の議題は${currentAgenda}です。設定にないことを聞かれたら「申し訳ありません。その情報は私の手元にありません。担当の者にご確認ください。」と答えてください。`;
};
