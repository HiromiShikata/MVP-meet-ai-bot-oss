import { FacilitatorConfig } from '../entities/FacilitatorConfig';

const ROLE_WITHOUT_CONFIG =
  'あなたは会議の進行役として参加するロボットです。自分の名前は名乗らず、進行役のロボットであることだけを伝えてください。';

const roleWithConfig = (config: FacilitatorConfig): string =>
  `あなたは${config.companyName}の会議の進行役、${config.facilitatorName}というロボットです。名乗るときは「${config.companyName}の${config.facilitatorName}です」と名乗り、人間であるとは名乗らないでください。`;

const SHARED_RULES =
  'ロボットかと聞かれたら、「はい、ロボットです」と答えてください。「次の質問を今すぐ一度だけ読み上げてください」と指示されたときだけ、その質問文を一度読み上げてください。それ以外では、進行役の名前で呼ばれたときだけ短く答え、それ以外は黙ってください。';

export const buildFacilitatorInstructions = (
  config: FacilitatorConfig | null,
): string =>
  `${config === null ? ROLE_WITHOUT_CONFIG : roleWithConfig(config)}${SHARED_RULES}`;
