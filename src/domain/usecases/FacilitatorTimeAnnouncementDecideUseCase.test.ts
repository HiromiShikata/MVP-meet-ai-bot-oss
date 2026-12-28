import { FacilitatorConfig } from '../entities/FacilitatorConfig';
import { decideTimeAnnouncements } from './FacilitatorTimeAnnouncementDecideUseCase';

const endMs = Date.parse('2027-01-10T02:00:00Z');
const config: FacilitatorConfig = {
  facilitatorName: 'Facilitator',
  companyName: 'テスト株式会社',
  meetingStartAtMs: Date.parse('2027-01-10T01:00:00Z'),
  meetingEndAtMs: endMs,
  greetingText: '',
  closingText: '',
  agenda: [],
  timeAnnouncementMinutesBeforeEnd: [10, 5],
  botSpeakerName: 'Facilitator',
  internalSpeakerNames: ['Example Host'],
  externalSpeakerNames: ['Guest Taro'],
};
const minute = 60000;

describe('decideTimeAnnouncements', () => {
  it.each([
    ['before the 10 minute mark', endMs - 11 * minute, [], []],
    ['at the 10 minute mark', endMs - 10 * minute, [], [10]],
    ['after the 10 minute mark and before 5', endMs - 7 * minute, [], [10]],
    [
      'at the 5 minute mark when 10 was already announced',
      endMs - 5 * minute,
      [10],
      [5],
    ],
    ['both announced already', endMs - 3 * minute, [10, 5], []],
    ['after the meeting end', endMs + minute, [], []],
    ['at the meeting end', endMs, [], []],
    ['both due at once, largest first', endMs - 6 * minute, [], [10]],
  ])('%s', (_label, nowMs, alreadyAnnouncedMinutes, expected) => {
    expect(
      decideTimeAnnouncements({ config, nowMs, alreadyAnnouncedMinutes }),
    ).toEqual(expected);
  });

  it('announces the defaults 10 and 5 minutes before the end only once each', () => {
    const at10 = decideTimeAnnouncements({
      config,
      nowMs: endMs - 10 * minute,
      alreadyAnnouncedMinutes: [],
    });
    const at5 = decideTimeAnnouncements({
      config,
      nowMs: endMs - 5 * minute,
      alreadyAnnouncedMinutes: at10,
    });
    expect([at10, at5]).toEqual([[10], [5]]);
  });
});
