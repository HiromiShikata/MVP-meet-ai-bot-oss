export type RecordingStopByVoiceOptions = {
  logEvent: (message: string) => void;
  /**
   * Must stop accepting transcript lines synchronously when called, and
   * resolve once the transcript output has been removed.
   */
  discardTranscript: () => Promise<void>;
  /** Starts discarding the recording; resolves when it is finished. */
  discardRecording: () => Promise<void>;
  reportFailure: (message: string) => void;
};

export class RecordingStopByVoiceUseCase {
  private requested = false;

  constructor(private readonly options: RecordingStopByVoiceOptions) {}

  run = (): void => {
    if (this.requested) return;
    this.requested = true;
    this.options.logEvent(
      'Stopping the recording and transcription on the voice request; deleting what was recorded.',
    );
    const transcriptDiscarded = this.options.discardTranscript();
    void (async (): Promise<void> => {
      try {
        await this.options.discardRecording();
      } catch (error: unknown) {
        this.options.reportFailure(`Recording stop failed: ${String(error)}`);
      }
      await transcriptDiscarded;
    })().catch((error: unknown) => {
      this.options.reportFailure(
        `Discarding the recorded output failed: ${String(error)}`,
      );
    });
  };
}
