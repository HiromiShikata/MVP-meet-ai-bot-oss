import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import {
  buildAgendaUpdateInstruction,
  buildFacilitatorInstructions,
} from './FacilitatorInstructionsBuildUseCase';

const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'テスト株式会社',
  meetingStartAtMs: 0,
  meetingEndAtMs: 1,
  greetingText: '',
  closingText: '',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
};

describe('buildFacilitatorInstructions', () => {
  it.each([
    [
      'with configuration',
      config,
      ['テスト株式会社', 'Facilitator', 'ロボット'],
    ],
    ['without configuration', null, ['ロボット']],
  ])(
    '%s names only the configured identity and answers the robot question',
    (_label, input, expected) => {
      const text = buildFacilitatorInstructions(input);
      for (const part of expected) expect(text).toContain(part);
      expect(text).toContain('ロボットかと聞かれたら');
      expect(text).not.toContain('Example Assistant');
    },
  );

  it('never embeds a name when no configuration is given', () => {
    expect(buildFacilitatorInstructions(null)).not.toContain('テスト株式会社');
  });

  it.each([
    [
      'keeps the agenda order and Japanese joining',
      [
        { title: '最初の議題', handOffText: '最初の議題です。' },
        { title: '次の議題', handOffText: '次の議題です。' },
      ],
      '議題一覧は最初の議題、次の議題です。',
    ],
    ['uses なし for an empty agenda', [], '議題一覧はなしです。'],
  ])(
    'keeps the configured agenda text %s',
    (_label, agenda, expectedAgendaText) => {
      const instructions = buildFacilitatorInstructions({ ...config, agenda });

      expect(instructions).toContain(expectedAgendaText);
    },
  );

  it('keeps the first agenda item as the current agenda', () => {
    const instructions = buildFacilitatorInstructions({
      ...config,
      agenda: [
        { title: '現在の議題', handOffText: '次は現在の議題です。' },
        { title: '次の議題', handOffText: '次は次の議題です。' },
      ],
    });

    expect(instructions).toContain('現在の議題は現在の議題です。');
  });

  it('states the selected current item and only the next item for next-item questions', () => {
    const instructions = buildFacilitatorInstructions(
      {
        ...config,
        agenda: [
          { title: '最初の議題', handOffText: '最初の議題です。' },
          { title: '現在の議題', handOffText: '現在の議題です。' },
          { title: '次の議題', handOffText: '次の議題です。' },
        ],
      },
      1,
    );

    expect(instructions).toContain('現在の議題は現在の議題です。');
    expect(instructions).toContain('次の議題は次の議題です。');
    expect(instructions).toContain(
      '「次の議題は何ですか」と尋ねられたら、次の議題だけを答えてください。議題一覧の全体は答えないでください。',
    );
  });

  it('builds a silent agenda update instruction', () => {
    const instruction = buildAgendaUpdateInstruction(
      {
        ...config,
        agenda: [
          { title: '最初の議題', handOffText: '最初の議題です。' },
          { title: '次の議題', handOffText: '次の議題です。' },
        ],
      },
      1,
    );

    expect(instruction).toContain('現在の議題は次の議題です。');
    expect(instruction).toContain('次の議題はなしです。');
    expect(instruction).toContain('この更新には何も答えないでください。');
  });

  it('keeps the null-config output exactly', () => {
    expect(buildFacilitatorInstructions(null)).toBe(
      'あなたは会議の進行役として参加するロボットです。自分の名前は名乗らず、進行役のロボットであることだけを伝えてください。ロボットかと聞かれたら、「はい、ロボットです」と答えてください。「次の質問を今すぐ一度だけ読み上げてください」と指示されたときだけ、その質問文を一度読み上げてください。質問が言い終わるまで答えず、相づちを言わないでください。名前を呼ばれただけのときや、話の途中の短い間では、返事も相づちもせず、質問や依頼を言い終わるまで待ってください。進行役の名前で呼ばれたときだけ短く答え、それ以外は黙ってください。句読点で止まらず、息継ぎもせず、一気に話してください。標準語で、会社員が社内の会議で用件を急いで同僚に伝えるときの早口で話してください。一秒に九拍から十拍の速さを最後まで保ち、文と文の間も空けずに続けます。抑揚は控えめにしますが、棒読みにはしません。ナレーションやアナウンス、接客のような、丁寧に聞かせる読み方はしません。「議事録」は「ぎじろく」と読んでください。',
    );
  });

  it('keeps the unknown-information response sentence', () => {
    expect(buildFacilitatorInstructions(config)).toContain(
      '設定にないことを聞かれたら「申し訳ありません。その情報は私の手元にありません。担当の者にご確認ください。」と答えてください。',
    );
  });

  it('answers the full agenda only for agenda-list questions', () => {
    const instructions = buildFacilitatorInstructions({
      ...config,
      agenda: [
        { title: '最初の議題', handOffText: '次は最初の議題です。' },
        { title: '次の議題', handOffText: '次は次の議題です。' },
      ],
    });

    expect(instructions).toContain(
      '現在の議題は最初の議題です。「今日の議題」「議題は何ですか」と尋ねられたら、議題一覧の議題を一つも省かず順に全部答えてください。「今の議題」「いま何の話をしていますか」と尋ねられたときだけ、現在の議題を答えてください。「今の」や「いま」を付けて尋ねられたときは、「議題は何ですか」を含んでいても、現在の議題だけを答えてください。設定にないことを聞かれたら',
    );
  });

  it.each([
    [
      'full-agenda questions',
      '「今日の議題」「議題は何ですか」と尋ねられたら、議題一覧の議題を一つも省かず順に全部答えてください。',
    ],
    [
      'current-agenda questions',
      '「今の議題」「いま何の話をしていますか」と尋ねられたときだけ、現在の議題を答えてください。',
    ],
    [
      'overlapping current-agenda questions',
      '「今の」や「いま」を付けて尋ねられたときは、「議題は何ですか」を含んでいても、現在の議題だけを答えてください。',
    ],
  ])('states the agenda-question precedence for %s', (_label, expectedRule) => {
    expect(buildFacilitatorInstructions(config)).toContain(expectedRule);
  });

  it('includes the configured meeting times, complete agenda, and current first item', () => {
    const configured = {
      ...config,
      meetingStartAtMs: Date.UTC(2026, 11, 28, 19, 0),
      meetingEndAtMs: Date.UTC(2026, 11, 28, 20, 0),
      agenda: [
        { title: '新サービスのお見積もり', handOffText: '次は見積もりです。' },
        { title: '来月の定例日程', handOffText: '次は定例日程です。' },
      ],
    };

    const instructions = buildFacilitatorInstructions(configured);

    expect(instructions).toContain('新サービスのお見積もり');
    expect(instructions).toContain('来月の定例日程');
    expect(instructions).toContain('現在の議題');
    expect(instructions).toContain('新サービスのお見積もり');
    expect(instructions).toContain('設定にないこと');
    expect(instructions).toContain(
      '申し訳ありません。その情報は私の手元にありません。担当の者にご確認ください。',
    );
    expect(instructions).toContain('質問が言い終わるまで');
    expect(instructions).toContain('相づちを言わない');
  });

  it.each([
    [
      'on the hour',
      Date.UTC(2026, 11, 28, 19, 0),
      Date.UTC(2026, 11, 28, 21, 0, 28),
      '会議の開始時刻は2026年12月29日午前4時、終了時刻は2026年12月29日午前6時です。',
    ],
    [
      'between hours',
      Date.UTC(2026, 11, 28, 19, 5),
      Date.UTC(2026, 11, 28, 21, 30, 28),
      '会議の開始時刻は2026年12月29日午前4時5分、終了時刻は2026年12月29日午前6時30分です。',
    ],
    [
      'midnight',
      Date.UTC(2026, 11, 28, 15, 0),
      Date.UTC(2026, 11, 28, 15, 0),
      '会議の開始時刻は2026年12月29日午前0時、終了時刻は2026年12月29日午前0時です。',
    ],
    [
      'midnight thirty',
      Date.UTC(2026, 11, 28, 15, 30),
      Date.UTC(2026, 11, 28, 15, 30),
      '会議の開始時刻は2026年12月29日午前0時30分、終了時刻は2026年12月29日午前0時30分です。',
    ],
    [
      'morning nine',
      Date.UTC(2026, 11, 28, 0, 0),
      Date.UTC(2026, 11, 28, 0, 0),
      '会議の開始時刻は2026年12月28日午前9時、終了時刻は2026年12月28日午前9時です。',
    ],
    [
      'morning nine thirty',
      Date.UTC(2026, 11, 28, 0, 30),
      Date.UTC(2026, 11, 28, 0, 30),
      '会議の開始時刻は2026年12月28日午前9時30分、終了時刻は2026年12月28日午前9時30分です。',
    ],
    [
      'morning eleven fifty-nine',
      Date.UTC(2026, 11, 28, 2, 59),
      Date.UTC(2026, 11, 28, 2, 59),
      '会議の開始時刻は2026年12月28日午前11時59分、終了時刻は2026年12月28日午前11時59分です。',
    ],
    [
      'noon',
      Date.UTC(2026, 11, 28, 3, 0),
      Date.UTC(2026, 11, 28, 3, 0),
      '会議の開始時刻は2026年12月28日正午、終了時刻は2026年12月28日正午です。',
    ],
    [
      'afternoon zero thirty',
      Date.UTC(2026, 11, 28, 3, 30),
      Date.UTC(2026, 11, 28, 3, 30),
      '会議の開始時刻は2026年12月28日午後0時30分、終了時刻は2026年12月28日午後0時30分です。',
    ],
    [
      'afternoon three',
      Date.UTC(2026, 11, 28, 6, 0),
      Date.UTC(2026, 11, 28, 6, 0),
      '会議の開始時刻は2026年12月28日午後3時、終了時刻は2026年12月28日午後3時です。',
    ],
    [
      'afternoon three thirty',
      Date.UTC(2026, 11, 28, 6, 30),
      Date.UTC(2026, 11, 28, 6, 30),
      '会議の開始時刻は2026年12月28日午後3時30分、終了時刻は2026年12月28日午後3時30分です。',
    ],
    [
      'afternoon eleven fifty-nine',
      Date.UTC(2026, 11, 28, 14, 59),
      Date.UTC(2026, 11, 28, 14, 59),
      '会議の開始時刻は2026年12月28日午後11時59分、終了時刻は2026年12月28日午後11時59分です。',
    ],
  ])(
    'gives the voice API Japan-time start and end times %s',
    (_label, meetingStartAtMs, meetingEndAtMs, expected) => {
      const instructions = buildFacilitatorInstructions({
        ...config,
        meetingStartAtMs,
        meetingEndAtMs,
      });

      expect(instructions).toContain(expected);
    },
  );

  it.each([
    [
      'with configuration',
      config,
      '会議の開始時刻は1970年1月1日午前9時、終了時刻は1970年1月1日午前9時です。時刻を答えるときは、午前か午後を省かずに言ってください。正午は「正午」と言ってください。',
    ],
    ['without configuration', null, null],
  ])(
    'states the complete period when answering a time question %s',
    (_label, input, expected) => {
      const instructions = buildFacilitatorInstructions(input);

      if (expected) {
        expect(instructions).toContain(expected);
      } else {
        expect(instructions).not.toContain('時刻を答えるときは');
      }
    },
  );
});

describe('end time question instruction', () => {
  it('gives the end time as a sentence to read out at once, without a preamble', () => {
    const instructions = buildFacilitatorInstructions({
      ...config,
      meetingEndAtMs: Date.UTC(2027, 0, 1, 13, 47),
    });
    expect(instructions).toContain(
      '終了時刻を尋ねられたら、前置きを言わず、次の文をそのまま読んでください。「会議は午後10時47分までです。」',
    );
  });
});

describe('quiet voice instruction', () => {
  it('states the exact quiet-wait rule', () => {
    expect(buildFacilitatorInstructions(config)).toContain(
      '名前を呼ばれただけのときや、話の途中の短い間では、返事も相づちもせず、質問や依頼を言い終わるまで待ってください。',
    );
  });
});

describe('buildFacilitatorInstructions agenda hand-off rule', () => {
  it('tells GPT-Live not to speak on a request to move to the next agenda item', () => {
    const instructions = buildFacilitatorInstructions({
      facilitatorName: 'Facilitator',
      companyName: 'テスト株式会社',
      meetingStartAtMs: 0,
      meetingEndAtMs: 60 * 60000,
      greetingText: 'greeting',
      closingText: 'closing',
      agenda: [
        { title: '議題一', handOffText: '議題一です。' },
        { title: '議題二', handOffText: '議題二です。' },
      ],
      timeAnnouncementMinutesBeforeEnd: [10],
      botSpeakerName: 'Facilitator',
      internalSpeakerNames: ['Example Host'],
      externalSpeakerNames: ['Guest Taro'],
    });
    expect(instructions).toContain(
      '「次の議題に進みましょう」のように議題を進める依頼を受けたときは、名前で呼ばれたときも声を出さず、指示された案内だけを読んでください。「次の議題は何ですか」という質問には、これまでどおり答えてください。',
    );
  });
});
