import { createCommandRunner, nodeCommandRunner } from './NodeCommandRunner';

describe('createCommandRunner', () => {
  it('maps every process outcome to a command outcome', async () => {
    const cases = [
      {
        name: 'successful exit',
        spawnOutcome: {
          code: 0,
          stdout: 'output',
          stderr: 'warning',
          spawnError: null,
        },
        expected: { exitCode: 0, stdout: 'output', stderr: 'warning' },
      },
      {
        name: 'non-zero exit',
        spawnOutcome: {
          code: 2,
          stdout: 'partial',
          stderr: 'failed',
          spawnError: null,
        },
        expected: { exitCode: 2, stdout: 'partial', stderr: 'failed' },
      },
      {
        name: 'spawn error',
        spawnOutcome: {
          code: null,
          stdout: '',
          stderr: '',
          spawnError: 'command not found',
        },
        expected: { exitCode: 127, stdout: '', stderr: 'command not found' },
      },
      {
        name: 'signal termination',
        spawnOutcome: {
          code: null,
          stdout: 'before signal',
          stderr: 'terminated',
          spawnError: null,
        },
        expected: {
          exitCode: 1,
          stdout: 'before signal',
          stderr: 'terminated',
        },
      },
    ];

    for (const testCase of cases) {
      const calls: { command: string; args: string[] }[] = [];
      const spawnProcess = async (command: string, args: string[]) => {
        calls.push({ command, args });
        return testCase.spawnOutcome;
      };
      const commandRunner = createCommandRunner(spawnProcess);

      await expect(commandRunner('node', ['--version'])).resolves.toEqual(
        testCase.expected,
      );
      expect(calls).toEqual([{ command: 'node', args: ['--version'] }]);
    }
  });

  it('passes the command and arguments to the process spawner unchanged', async () => {
    const calls: { command: string; args: string[] }[] = [];
    const spawnProcess = async (command: string, args: string[]) => {
      calls.push({ command, args });
      return { code: 0, stdout: '', stderr: '', spawnError: null };
    };
    const commandRunner = createCommandRunner(spawnProcess);

    await commandRunner('node', ['script.js', '--flag', 'value']);

    expect(calls).toEqual([
      { command: 'node', args: ['script.js', '--flag', 'value'] },
    ]);
  });
});

describe('nodeCommandRunner output size', () => {
  it('returns output larger than the default 1 MiB buffer', async () => {
    const outcome = await nodeCommandRunner('node', [
      '-e',
      "process.stdout.write('x'.repeat(2 * 1024 * 1024))",
    ]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout.length).toBe(2 * 1024 * 1024);
  });
});
