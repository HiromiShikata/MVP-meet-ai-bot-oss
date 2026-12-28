import { FacilitatorConfig } from '../entities/FacilitatorConfig';

const MS_PER_MINUTE = 60000;

export const decideTimeAnnouncements = (input: {
  config: FacilitatorConfig;
  nowMs: number;
  alreadyAnnouncedMinutes: number[];
}): number[] => {
  const { config, nowMs, alreadyAnnouncedMinutes } = input;
  if (nowMs >= config.meetingEndAtMs) return [];
  return config.timeAnnouncementMinutesBeforeEnd
    .filter((minutes) => !alreadyAnnouncedMinutes.includes(minutes))
    .filter(
      (minutes) => nowMs >= config.meetingEndAtMs - minutes * MS_PER_MINUTE,
    )
    .sort((a, b) => b - a);
};
