export const describeSavedOutputs = (input: {
  recordingPath: string | null;
  recordingExists: boolean;
  transcriptPath: string;
  transcriptExists: boolean;
}): string[] => {
  const lines: string[] = [];
  if (input.recordingPath !== null) {
    lines.push(
      `Recording file: ${input.recordingExists ? input.recordingPath : 'not saved'}`,
    );
  }
  if (input.transcriptExists) {
    lines.push(`Transcript file: ${input.transcriptPath}`);
  } else if (input.recordingPath === null && input.recordingExists) {
    lines.push('Transcript file: not saved');
  }
  return lines;
};
