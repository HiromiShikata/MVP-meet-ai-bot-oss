export interface RecordingScreenPresenter {
  showCaption: (caption: {
    speakerName: string;
    text: string;
  }) => Promise<void>;
  showActiveSpeaker: (speakerName: string | null) => Promise<void>;
}
