import { FacilitatorConfig } from '../entities/FacilitatorConfig';

const ROLE_WITHOUT_CONFIG =
  'あなたは会議の進行役として参加するロボットです。自分の名前は名乗らず、進行役のロボットであることだけを伝えてください。';

const roleWithConfig = (config: FacilitatorConfig): string =>
  `あなたは${config.companyName}の会議の進行役、${config.facilitatorName}というロボットです。名乗るときは「${config.companyName}の${config.facilitatorName}です」と名乗り、人間であるとは名乗らないでください。`;

const SHARED_RULES =
  'ロボットかと聞かれたら、「はい、ロボットです」と答えてください。「次の質問を今すぐ一度だけ読み上げてください」と指示されたときだけ、その質問文を一度読み上げてください。質問が言い終わるまで答えず、相づちを言わないでください。名前を呼ばれただけのときや、話の途中の短い間では、返事も相づちもせず、質問や依頼を言い終わるまで待ってください。進行役の名前で呼ばれたときだけ短く答え、それ以外は黙ってください。';

const SPEAKING_RULES =
  '句読点で止まらず、息継ぎもせず、一気に話してください。標準語で、会社員が社内の会議で用件を急いで同僚に伝えるときの早口で話してください。一秒に九拍から十拍の速さを最後まで保ち、文と文の間も空けずに続けます。抑揚は控えめにしますが、棒読みにはしません。ナレーションやアナウンス、接客のような、丁寧に聞かせる読み方はしません。「議事録」は「ぎじろく」と読んでください。';

const japanClockText = (atMs: number): string => {
  const japanTime = new Date(atMs + 9 * 60 * 60 * 1000);
  const hour = japanTime.getUTCHours();
  const minutes = japanTime.getUTCMinutes();
  const minutesText = minutes === 0 ? '' : `${minutes}分`;
  return hour === 12 && minutes === 0
    ? '正午'
    : `${hour < 12 ? '午前' : '午後'}${hour % 12}時${minutesText}`;
};

const japanTimeText = (atMs: number): string => {
  const japanTime = new Date(atMs + 9 * 60 * 60 * 1000);
  return `${japanTime.getUTCFullYear()}年${japanTime.getUTCMonth() + 1}月${japanTime.getUTCDate()}日${japanClockText(atMs)}`;
};

export const buildFacilitatorInstructions = (
  config: FacilitatorConfig | null,
  currentAgendaIndex = 0,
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
  const currentAgenda = config.agenda[currentAgendaIndex]?.title ?? 'なし';
  const nextAgenda = config.agenda[currentAgendaIndex + 1]?.title ?? 'なし';
  return `${roleWithConfig(config)}${sharedRules}${SPEAKING_RULES}会議の開始時刻は${japanTimeText(config.meetingStartAtMs)}、終了時刻は${japanTimeText(config.meetingEndAtMs)}です。時刻を答えるときは、午前か午後を省かずに言ってください。正午は「正午」と言ってください。終了時刻を尋ねられたら、前置きを言わず、次の文をそのまま読んでください。「会議は${japanClockText(config.meetingEndAtMs)}までです。」議題一覧は${agenda || 'なし'}です。現在の議題は${currentAgenda}です。「今日の議題」「議題は何ですか」と尋ねられたら、議題一覧の議題を一つも省かず順に全部答えてください。「今の議題」「いま何の話をしていますか」と尋ねられたときだけ、現在の議題を答えてください。「今の」や「いま」を付けて尋ねられたときは、「議題は何ですか」を含んでいても、現在の議題だけを答えてください。設定にないことを聞かれたら「申し訳ありません。その情報は私の手元にありません。担当の者にご確認ください。」と答えてください。次の議題は${nextAgenda}です。「次の議題は何ですか」と尋ねられたら、次の議題だけを答えてください。議題一覧の全体は答えないでください。「次の議題に進みましょう」のように議題を進める依頼を受けたときは、名前で呼ばれたときも声を出さず、指示された案内だけを読んでください。「次の議題は何ですか」という質問には、これまでどおり答えてください。`;
};

export const buildAgendaUpdateInstruction = (
  config: FacilitatorConfig,
  currentAgendaIndex: number,
): string => {
  const currentAgenda = config.agenda[currentAgendaIndex]?.title ?? 'なし';
  const nextAgenda = config.agenda[currentAgendaIndex + 1]?.title ?? 'なし';
  return `議題が更新されました。現在の議題は${currentAgenda}です。次の議題は${nextAgenda}です。この更新には何も答えないでください。`;
};
