export interface BotImageFileRepository {
  exists: (botImagePath: string) => boolean;
}
