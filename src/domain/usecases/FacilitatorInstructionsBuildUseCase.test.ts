import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { buildFacilitatorInstructions } from './FacilitatorInstructionsBuildUseCase';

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
      '会議の開始時刻は2026年12月29日4時、終了時刻は2026年12月29日6時です。',
    ],
    [
      'between hours',
      Date.UTC(2026, 11, 28, 19, 5),
      Date.UTC(2026, 11, 28, 21, 30, 28),
      '会議の開始時刻は2026年12月29日4時5分、終了時刻は2026年12月29日6時30分です。',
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
});

describe('quiet voice instruction', () => {
  it('states the exact quiet-wait rule', () => {
    expect(buildFacilitatorInstructions(config)).toContain(
      '名前を呼ばれただけのときや、話の途中の短い間では、返事も相づちもせず、質問や依頼を言い終わるまで待ってください。',
    );
  });
});
