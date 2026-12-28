import { ChildProcess, spawn } from 'child_process';
import { statSync, unlinkSync } from 'fs';
import {
  RecordingCaptureHandle,
  RecordingProcessHost,
} from './RecordingProcessHost';

const waitForChildExit = (
  child: ChildProcess,
  timeoutMs: number,
): Promise<boolean> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });

const captureOutput = (
  command: string,
  commandArguments: string[],
): Promise<{ exitCode: number; stdout: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, commandArguments, {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.once('error', reject);
    child.once('close', (code) => resolve({ exitCode: code ?? 1, stdout }));
  });

export class NodeRecordingProcessHost implements RecordingProcessHost {
  startVirtualDisplay = async (): Promise<{
    displayName: string;
    stop: () => Promise<void>;
  }> => {
    const xvfb = spawn(
      'Xvfb',
      ['-displayfd', '3', '-screen', '0', '1280x720x24'],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] },
    );
    const displayPipe = xvfb.stdio[3];
    if (displayPipe === null || displayPipe === undefined) {
      xvfb.kill('SIGTERM');
      throw new Error('Xvfb did not provide a display number pipe');
    }
    const displayNumber = await new Promise<string>((resolve, reject) => {
      let received = '';
      displayPipe.on('data', (chunk: Buffer) => {
        received += chunk.toString();
        if (received.includes('\n')) {
          resolve(received.trim());
        }
      });
      xvfb.once('error', reject);
      xvfb.once('exit', () =>
        reject(new Error('Xvfb exited before reporting a display number')),
      );
    });
    return {
      displayName: `:${displayNumber}`,
      stop: async () => {
        if (xvfb.exitCode !== null || xvfb.signalCode !== null) {
          return;
        }
        xvfb.kill('SIGTERM');
        await waitForChildExit(xvfb, 5000);
      },
    };
  };

  createMonitoredAudioSink = async (
    sinkName: string,
  ): Promise<{ stop: () => Promise<void> }> => {
    const loaded = await captureOutput('pactl', [
      'load-module',
      'module-null-sink',
      `sink_name=${sinkName}`,
      `sink_properties=device.description=${sinkName}`,
    ]);
    const moduleIndex = loaded.stdout.trim();
    if (loaded.exitCode !== 0 || !/^\d+$/.test(moduleIndex)) {
      throw new Error(`pactl load-module failed: ${moduleIndex}`);
    }
    return {
      stop: async () => {
        await captureOutput('pactl', ['unload-module', moduleIndex]);
      },
    };
  };

  startCapture = (ffmpegArguments: string[]): RecordingCaptureHandle => {
    const child = spawn('ffmpeg', ffmpegArguments, {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.once('error', () => undefined);
    child.stdin?.on('error', () => undefined);
    return {
      requestStop: () => {
        child.stdin?.write('q');
      },
      waitForExit: (timeoutMs: number) => waitForChildExit(child, timeoutMs),
      kill: () => {
        child.kill('SIGINT');
      },
    };
  };

  runToCompletion = (
    command: string,
    commandArguments: string[],
  ): Promise<number> =>
    new Promise((resolve) => {
      const child = spawn(command, commandArguments, { stdio: 'ignore' });
      child.once('error', () => resolve(1));
      child.once('close', (code) => resolve(code ?? 1));
    });

  fileSizeBytes = (filePath: string): number | null => {
    try {
      return statSync(filePath).size;
    } catch {
      return null;
    }
  };

  removeFile = (filePath: string): void => {
    unlinkSync(filePath);
  };
}
