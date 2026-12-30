import { existsSync } from 'node:fs';
import { BotImageFileRepository } from '../../domain/usecases/adapter-interfaces/BotImageFileRepository';

export class NodeBotImageFileRepository implements BotImageFileRepository {
  exists = (botImagePath: string): boolean => existsSync(botImagePath);
}
