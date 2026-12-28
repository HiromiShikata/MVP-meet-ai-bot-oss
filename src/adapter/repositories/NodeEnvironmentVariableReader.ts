import { EnvironmentVariableReader } from '../../domain/usecases/adapter-interfaces/EnvironmentVariableReader';

export class NodeEnvironmentVariableReader implements EnvironmentVariableReader {
  read = (name: string): string | null => {
    const value = process.env[name];
    if (value === undefined || value === '') {
      return null;
    }
    return value;
  };
}
