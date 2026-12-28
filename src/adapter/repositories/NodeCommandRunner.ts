import { execFile } from 'child_process';

export const PROCESS_OUTPUT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export type CommandOutcome = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type SpawnOutcome = {
  code: number | null;
  stdout: string;
  stderr: string;
  spawnError: string | null;
};

export type ProcessRunner = (
  command: string,
  args: string[],
) => Promise<CommandOutcome>;

export const createCommandRunner =
  (
    spawnProcess: (command: string, args: string[]) => Promise<SpawnOutcome>,
  ): ProcessRunner =>
  async (command, args) => {
    const { code, stdout, stderr, spawnError } = await spawnProcess(
      command,
      args,
    );

    if (spawnError !== null) {
      return { exitCode: 127, stdout, stderr: spawnError };
    }

    return { exitCode: code ?? 1, stdout, stderr };
  };

const spawnProcess = (command: string, args: string[]): Promise<SpawnOutcome> =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      { maxBuffer: PROCESS_OUTPUT_MAX_BUFFER_BYTES },
      (error, stdout, stderr) => {
        resolve({
          code:
            error && typeof error.code === 'number'
              ? error.code
              : error
                ? null
                : 0,
          stdout,
          stderr,
          spawnError:
            error && typeof error.code !== 'number' ? error.message : null,
        });
      },
    );
  });

export const nodeCommandRunner: ProcessRunner =
  createCommandRunner(spawnProcess);
