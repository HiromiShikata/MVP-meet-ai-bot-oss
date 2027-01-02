import { RecordingStopByVoiceUseCase } from './RecordingStopByVoiceUseCase';

type Deferred = { promise: Promise<void>; resolve: () => void };

const deferred = (): Deferred => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const resolvedDeferred = (): Deferred => {
  const pending = deferred();
  pending.resolve();
  return pending;
};

const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

const build = (input: {
  recordingDiscard?: () => Promise<void>;
  transcriptRemoval?: Deferred;
  transcriptDiscard?: () => Promise<void>;
}) => {
  const order: string[] = [];
  const events: string[] = [];
  const failures: string[] = [];
  let transcriptClosed = false;
  const transcriptRemoval = input.transcriptRemoval ?? resolvedDeferred();
  const useCase = new RecordingStopByVoiceUseCase({
    logEvent: (message) => {
      events.push(message);
    },
    discardTranscript:
      input.transcriptDiscard ??
      (async () => {
        transcriptClosed = true;
        order.push('transcript-closed');
        await transcriptRemoval.promise;
        order.push('transcript-removed');
      }),
    discardRecording:
      input.recordingDiscard ??
      (async () => {
        order.push('recording-discarded');
      }),
    reportFailure: (message) => {
      failures.push(message);
    },
  });
  const writeCaption = (text: string): string | null =>
    transcriptClosed ? null : text;
  return { useCase, order, events, failures, writeCaption };
};

describe('RecordingStopByVoiceUseCase', () => {
  it('closes the transcript synchronously on the request, before the recording discard starts', () => {
    const recording = deferred();
    const recordingStarted: string[] = [];
    const { useCase, order, writeCaption } = build({
      recordingDiscard: async () => {
        recordingStarted.push('recording-discard-started');
        await recording.promise;
      },
    });

    useCase.run();

    expect(order).toEqual(['transcript-closed']);
    expect(recordingStarted).toEqual(['recording-discard-started']);
    expect(writeCaption('a line spoken after the request')).toBeNull();
  });

  it('removes the transcript only after the recording discard has completed', async () => {
    const recording = deferred();
    const transcriptRemoval = deferred();
    const { useCase, order } = build({
      recordingDiscard: async () => {
        await recording.promise;
        order.push('recording-discarded');
      },
      transcriptRemoval,
    });

    useCase.run();
    await flush();
    expect(order).toEqual(['transcript-closed']);

    recording.resolve();
    await flush();
    expect(order).toEqual(['transcript-closed', 'recording-discarded']);

    transcriptRemoval.resolve();
    await flush();
    expect(order).toEqual([
      'transcript-closed',
      'recording-discarded',
      'transcript-removed',
    ]);
  });

  it('runs the discard once for repeated requests', async () => {
    const recordingDiscard = jest.fn(async () => undefined);
    const { useCase, order } = build({ recordingDiscard });

    useCase.run();
    useCase.run();
    await flush();

    expect(recordingDiscard).toHaveBeenCalledTimes(1);
    expect(order.filter((step) => step === 'transcript-closed')).toHaveLength(
      1,
    );
  });

  it('reports a failed recording discard and still removes the transcript', async () => {
    const { useCase, order, failures } = build({
      recordingDiscard: async () => {
        throw new Error('ffmpeg failed');
      },
    });

    useCase.run();
    await flush();

    expect(failures).toEqual([
      expect.stringContaining('Recording stop failed: Error: ffmpeg failed'),
    ]);
    expect(order).toEqual(['transcript-closed', 'transcript-removed']);
  });

  it('reports a failed transcript removal without failing while the recording discard runs', async () => {
    const recordingGate = deferred();
    const { useCase, order, failures } = build({
      transcriptDiscard: async () => {
        throw new Error('EACCES');
      },
      recordingDiscard: async () => {
        await recordingGate.promise;
        order.push('recording-discarded');
      },
    });

    useCase.run();
    await flush();
    recordingGate.resolve();
    await flush();

    expect(failures).toEqual([
      expect.stringContaining('Transcript removal failed: Error: EACCES'),
    ]);
    expect(order).toEqual(['recording-discarded']);
  });
});
