#!/usr/bin/env node
import { existsSync, readFileSync, rmSync } from 'fs';
import { ensureOwnerOnlyDirectory } from '../../repositories/ownerOnlyFileSystem';
import { resolveScreenshotDirectory } from './resolveScreenshotDirectory';
import { dirname, resolve } from 'path';
import { MeetAccount } from '../../../domain/entities/MeetAccount';
import { RecordingConfig } from '../../../domain/entities/RecordingConfig';
import { MeetingSessionConfig } from '../../../domain/entities/MeetingSessionConfig';
import { MeetAccountSelectUseCase } from '../../../domain/usecases/MeetAccountSelectUseCase';
import { MeetingJoinAndTranscribeUseCase } from '../../../domain/usecases/MeetingJoinAndTranscribeUseCase';
import { MeetingSuperviseUseCase } from '../../../domain/usecases/MeetingSuperviseUseCase';
import { MeetJoinDecideUseCase } from '../../../domain/usecases/MeetJoinDecideUseCase';
import { RecordingStopDecideUseCase } from '../../../domain/usecases/RecordingStopDecideUseCase';
import { RecordingStopByVoiceUseCase } from '../../../domain/usecases/RecordingStopByVoiceUseCase';
import { FfmpegMeetingRecorder } from '../../repositories/FfmpegMeetingRecorder';
import { FileTranscriptRepository } from '../../repositories/FileTranscriptRepository';
import { describeSavedOutputs } from './describeSavedOutputs';
import { NodeEnvironmentVariableReader } from '../../repositories/NodeEnvironmentVariableReader';
import { NodeRecordingProcessHost } from '../../repositories/NodeRecordingProcessHost';
import { NodeTotpGenerator } from '../../repositories/NodeTotpGenerator';
import {
  PlaywrightMeetSessionRepository,
  PlaywrightMeetSessionOptions,
} from '../../repositories/PlaywrightMeetSessionRepository';
import { RealSleeper } from '../../repositories/RealSleeper';
import { FileGoogleCredentialRepository } from '../../repositories/FileGoogleCredentialRepository';
import { loadMeetAccounts } from './accounts';
import { isGoogleMeetUrl } from './meetUrl';
import { resolveRecordingConfig } from './resolveRecordingOptions';
import { resolveSessionOptions } from './resolveSessionOptions';
import { resolveChatMessageOption } from './resolveChatMessageOption';
import { resolveVoiceConsentOptions } from './resolveVoiceConsentOptions';
import { resolveVoiceConsentRunPlan } from './resolveVoiceConsentRunPlan';
import { PipeWireVoiceAudioDeviceRepository } from '../../repositories/PipeWireVoiceAudioDeviceRepository';
import { nodeCommandRunner } from '../../repositories/NodeCommandRunner';
import { chromium } from 'playwright';
import {
  ChromiumGptLiveAudioTransport,
  resolveGptLiveBrowserLaunchOptions,
} from '../../repositories/ChromiumGptLiveAudioTransport';
import { OpenAiGptLiveVoiceAssistantSessionRepository } from '../../repositories/OpenAiGptLiveVoiceAssistantSessionRepository';
import { FileVoiceConsentRecordRepository } from '../../repositories/FileVoiceConsentRecordRepository';
import { VoiceConsentSessionRunUseCase } from '../../../domain/usecases/VoiceConsentSessionRunUseCase';
import {
  FACILITATION_TICK_MS,
  waitUntilFacilitatorStart,
} from '../../../domain/usecases/FacilitationRunUseCase';
import { parseFacilitatorConfig } from '../../../domain/usecases/FacilitatorConfigParseUseCase';
import { FacilitatorConfig } from '../../../domain/entities/FacilitatorConfig';
import { toImageDataUrl } from '../../../domain/usecases/toImageDataUrl';
import { FileConversationLogRepository } from '../../repositories/FileConversationLogRepository';
import { FileVoiceSessionEventRepository } from '../../repositories/FileVoiceSessionEventRepository';
import { ConversationRecordUseCase } from '../../../domain/usecases/ConversationRecordUseCase';
import { NodeBotImageFileRepository } from '../../repositories/NodeBotImageFileRepository';
import { createCdpTabMeetingRecorder } from './createCdpTabMeetingRecorder';

const parseArguments = (
  argv: string[],
): { flags: Record<string, string | boolean>; positionals: string[] } => {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      index += 1;
    }
  }
  return { flags, positionals };
};

const runPreJoinOnly = async (
  meetSessionRepository: PlaywrightMeetSessionRepository,
  googleCredentialRepository: FileGoogleCredentialRepository,
  transcriptRepository: FileTranscriptRepository,
  config: MeetingSessionConfig,
): Promise<void> => {
  try {
    await meetSessionRepository.launch(
      config.account.profileDir,
      config.account.profileDirectoryName,
    );
    const credential = await googleCredentialRepository.get(config.account);
    await meetSessionRepository.signInIfNeeded(credential);
    await meetSessionRepository.gotoPreJoin(config.meetUrl);
    await meetSessionRepository.disableMicAndCamera();
    const controls = await meetSessionRepository.detectJoinControls();
    transcriptRepository.event(
      `pre-join-only: existingDevice=${controls.existingDeviceJoinAvailable} lone=${controls.loneJoinAvailable}; not joining.`,
    );
  } finally {
    await meetSessionRepository.close();
  }
};

const usageLine =
  'Usage: meet-ai-bot <meet-url> --account <key from MEET_ACCOUNTS_FILE> [--require-existing-device true|false] [--record [--record-alone-stop-minutes N] [--record-hard-stop-at ISO8601]] [--voice-consent-mode] [--help]\n';

const main = async (): Promise<void> => {
  const environmentVariableReader = new NodeEnvironmentVariableReader();
  const { flags, positionals } = parseArguments(process.argv.slice(2));
  if (flags.help === true) {
    process.stdout.write(usageLine);
    process.exit(0);
    return;
  }
  const flagString = (name: string): string | null =>
    typeof flags[name] === 'string' ? (flags[name] as string) : null;

  const meetUrl =
    flagString('url') ??
    environmentVariableReader.read('MEET_URL') ??
    positionals[0] ??
    '';
  const joinMode = (
    flagString('join') ??
    environmentVariableReader.read('MEET_JOIN_MODE') ??
    'google'
  ).toLowerCase();
  const accountKey =
    flagString('account') ??
    environmentVariableReader.read('MEET_ACCOUNT') ??
    '';

  if (!isGoogleMeetUrl(meetUrl)) {
    process.stderr.write(
      `ERROR: a valid Google Meet URL is required (got "${meetUrl}").\n`,
    );
    process.stderr.write(usageLine);
    process.exit(2);
    return;
  }
  if (joinMode !== 'google') {
    process.stderr.write(
      `ERROR: unsupported join mode "${joinMode}". Only "google" is supported.\n`,
    );
    process.exit(2);
    return;
  }

  let requireExistingDeviceOverride: boolean | undefined;
  let maxDurationMs: number;
  let admissionTimeoutMs: number;
  let rejoinBackoffMs: number;
  let waitForExistingDevicePollMs: number;
  try {
    const sessionOptions = resolveSessionOptions(flags, (name) =>
      environmentVariableReader.read(name),
    );
    requireExistingDeviceOverride =
      sessionOptions.requireExistingDeviceOverride;
    maxDurationMs = sessionOptions.maxDurationMs;
    admissionTimeoutMs = sessionOptions.admissionTimeoutMs;
    rejoinBackoffMs = sessionOptions.rejoinBackoffMs;
    waitForExistingDevicePollMs = sessionOptions.waitForExistingDevicePollMs;
  } catch (error) {
    process.stderr.write(
      `ERROR: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(2);
    return;
  }

  let account: MeetAccount;
  let requireExistingDevice: boolean;
  try {
    const selection = await new MeetAccountSelectUseCase().run({
      accountKey,
      accounts: loadMeetAccounts(
        environmentVariableReader.read('MEET_ACCOUNTS_FILE'),
      ),
      requireExistingDeviceOverride:
        requireExistingDeviceOverride === null
          ? undefined
          : requireExistingDeviceOverride,
    });
    account = selection.account;
    requireExistingDevice = selection.requireExistingDevice;
  } catch (error) {
    process.stderr.write(
      `ERROR: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(2);
    return;
  }

  let voiceConsentOptions: ReturnType<typeof resolveVoiceConsentOptions>;
  try {
    voiceConsentOptions = resolveVoiceConsentOptions({
      voiceConsentMode: flags['voice-consent-mode'] === true,
      voiceConsentAllowed: account.voiceConsentEnabled,
      costLimitUsd: flagString('voice-cost-limit-usd'),
    });
  } catch (error) {
    process.stderr.write(
      `ERROR: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(2);
    return;
  }
  let facilitatorConfig: FacilitatorConfig | null = null;
  const facilitatorConfigPath = flagString('facilitator-config');
  if (facilitatorConfigPath !== null) {
    try {
      if (!voiceConsentOptions.enabled) {
        throw new Error('--facilitator-config requires --voice-consent-mode');
      }
      facilitatorConfig = parseFacilitatorConfig(
        JSON.parse(readFileSync(facilitatorConfigPath, 'utf8')),
        new NodeBotImageFileRepository(),
      );
    } catch (error) {
      process.stderr.write(
        `ERROR: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(2);
      return;
    }
  }
  if (voiceConsentOptions.enabled && facilitatorConfig === null) {
    process.stderr.write(
      'ERROR: --voice-consent-mode requires --facilitator-config\n',
    );
    process.exit(2);
    return;
  }
  const runPlan = resolveVoiceConsentRunPlan({
    voiceConsentEnabled: voiceConsentOptions.enabled,
  });

  const outDir =
    flagString('out-dir') ??
    environmentVariableReader.read('MEET_OUT_DIR') ??
    process.cwd();
  const jsonlPath = resolve(
    outDir,
    flagString('jsonl') ??
      environmentVariableReader.read('MEET_JSONL') ??
      'meet-stream.jsonl',
  );
  const textPath = resolve(
    outDir,
    flagString('txt') ??
      environmentVariableReader.read('MEET_TXT') ??
      'meet-stream.txt',
  );
  const transcriptPath = resolve(outDir, 'transcript.txt');
  const screenshotDir = resolveScreenshotDirectory(
    flagString('screenshot-dir') ??
      environmentVariableReader.read('MEET_SCREENSHOT_DIR'),
  );
  ensureOwnerOnlyDirectory(outDir);
  ensureOwnerOnlyDirectory(dirname(jsonlPath));
  ensureOwnerOnlyDirectory(dirname(textPath));
  ensureOwnerOnlyDirectory(dirname(transcriptPath));
  if (screenshotDir !== null) {
    ensureOwnerOnlyDirectory(screenshotDir);
  }

  let recording: RecordingConfig | null;
  try {
    recording = resolveRecordingConfig(
      runPlan.forcesRecording ? { ...flags, record: true } : flags,
      (name) => environmentVariableReader.read(name),
      outDir,
    );
  } catch (error) {
    process.stderr.write(
      `ERROR: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(2);
    return;
  }

  const headful =
    flags.headful === true ||
    environmentVariableReader.read('MEET_HEADFUL') === '1' ||
    environmentVariableReader.read('MEET_HEADFUL') === 'true';
  const preJoinOnly =
    flags['pre-join-only'] === true ||
    environmentVariableReader.read('MEET_PRE_JOIN_ONLY') === '1' ||
    environmentVariableReader.read('MEET_PRE_JOIN_ONLY') === 'true';

  if (
    voiceConsentOptions.enabled &&
    !preJoinOnly &&
    !environmentVariableReader.read('OPENAI_API_KEY')
  )
    throw new Error('OPENAI_API_KEY is missing');

  const chatMessageOption = runPlan.readsChatMessageOption
    ? resolveChatMessageOption({
        chatMessageFilePath:
          flagString('chat-message-file') ??
          environmentVariableReader.read('MEET_CHAT_MESSAGE_FILE'),
        recordingEnabled: recording !== null,
        readTextFile: (filePath) => readFileSync(filePath, 'utf8'),
      })
    : { kind: 'ok' as const, chatMessage: null };
  if (chatMessageOption.kind === 'error') {
    process.stderr.write(`ERROR: ${chatMessageOption.message}\n`);
    process.exit(2);
    return;
  }

  const transcriptRepository = new FileTranscriptRepository(
    jsonlPath,
    textPath,
    transcriptPath,
    {
      printUtterances: !voiceConsentOptions.enabled,
      writeCaptionsToTranscript: !voiceConsentOptions.enabled,
    },
  );
  const voiceAudioDevices = runPlan.usesVirtualAudioDevices
    ? await new PipeWireVoiceAudioDeviceRepository(
        nodeCommandRunner,
        new RealSleeper(),
        () => Date.now(),
      ).ensureVirtualDevices()
    : undefined;
  const launchOptions: PlaywrightMeetSessionOptions = {
    headful,
    chromeCdpEndpoint: environmentVariableReader.read(
      'MEET_CHROME_CDP_ENDPOINT',
    ),
    screenshotDir,
    voiceAudioDevices,
    facilitatorName: facilitatorConfig?.facilitatorName,
    companyName: facilitatorConfig?.companyName,
    botImageDataUrl: facilitatorConfig?.botImagePath
      ? toImageDataUrl(
          new Uint8Array(readFileSync(facilitatorConfig.botImagePath)),
          facilitatorConfig.botImagePath,
        )
      : null,
  };
  const meetSessionRepository = new PlaywrightMeetSessionRepository(
    transcriptRepository,
    new NodeTotpGenerator(),
    environmentVariableReader,
    launchOptions,
  );
  const googleCredentialRepository = new FileGoogleCredentialRepository(
    environmentVariableReader,
    transcriptRepository,
  );

  const config: MeetingSessionConfig = {
    meetUrl,
    account,
    requireExistingDevice,
    maxDurationMs,
    admissionTimeoutMs,
    recording: preJoinOnly ? null : recording,
    chatMessage: chatMessageOption.chatMessage,
  };

  const actualRecorder =
    recording !== null && !preJoinOnly
      ? launchOptions.chromeCdpEndpoint
        ? createCdpTabMeetingRecorder({
            pageGetter: () => meetSessionRepository.getPage(),
            transcriptRepository,
            voiceConsentEnabled: voiceConsentOptions.enabled,
          })
        : new FfmpegMeetingRecorder(
            new NodeRecordingProcessHost(),
            transcriptRepository,
            `meet-record-${process.pid}`,
          )
      : null;
  if (actualRecorder instanceof FfmpegMeetingRecorder) {
    launchOptions.headful = true;
    try {
      launchOptions.launchEnvironment =
        await actualRecorder.prepareEnvironment();
    } catch (error) {
      await actualRecorder.stop();
      await transcriptRepository.close();
      throw error;
    }
  }

  transcriptRepository.event(
    `meet-ai-bot starting account=${account.key} email=${account.email} requireExistingDevice=${requireExistingDevice} url=${meetUrl}`,
  );
  transcriptRepository.event(`Persistent profile: ${account.profileDir}`);

  const control = { stopped: false };
  const voiceSessionEventLog = new FileVoiceSessionEventRepository(
    resolve(outDir, 'voice-session-events.jsonl'),
  );
  const conversationRecorder = new ConversationRecordUseCase({
    repository: new FileConversationLogRepository(outDir),
    screen: meetSessionRepository,
    sessionEventLog: voiceSessionEventLog,
    botSpeakerName: facilitatorConfig?.facilitatorName ?? 'Facilitator',
    now: () => Date.now(),
    log: (message) => transcriptRepository.event(message),
    participantDirectory: meetSessionRepository,
  });
  const onStopSignal = (): void => {
    if (control.stopped) {
      return;
    }
    control.stopped = true;
    transcriptRepository.event('Received stop signal; finishing up.');
  };
  process.on('SIGINT', onStopSignal);
  process.on('SIGTERM', onStopSignal);
  process.on('SIGHUP', onStopSignal);

  const browserEnvironment = { ...process.env };
  delete browserEnvironment.OPENAI_API_KEY;
  const discardRecordingOnVoiceStop = async (): Promise<void> => {
    try {
      if (actualRecorder?.discard) await actualRecorder.discard();
      else await actualRecorder?.stop();
    } finally {
      if (recording !== null && actualRecorder?.discard === undefined) {
        rmSync(recording.outputFilePath, { force: true });
      }
    }
  };
  const recordingStopByVoice = new RecordingStopByVoiceUseCase({
    logEvent: (message) => transcriptRepository.event(message),
    discardTranscript: () => transcriptRepository.discard(),
    discardRecording: discardRecordingOnVoiceStop,
    reportFailure: (message) => process.stderr.write(`${message}\n`),
  });
  const stopRecordingByVoice = (): void => recordingStopByVoice.run();
  const stopRecordingAtCostLimit = async (): Promise<void> => {
    await actualRecorder?.stop();
  };
  const gate =
    voiceAudioDevices && voiceConsentOptions.enabled && !preJoinOnly
      ? new VoiceConsentSessionRunUseCase({
          session: new OpenAiGptLiveVoiceAssistantSessionRepository({
            fetch,
            readApiKey: () =>
              environmentVariableReader.read('OPENAI_API_KEY') ?? undefined,
            transport: new ChromiumGptLiveAudioTransport({
              inputSourceName: voiceAudioDevices.meetingAudioSourceName,
              outputSinkName: voiceAudioDevices.micSinkName,
              launchBrowser: () =>
                chromium.launch(
                  resolveGptLiveBrowserLaunchOptions(
                    browserEnvironment as Record<string, string>,
                  ),
                ),
              now: () => Date.now(),
            }),
            logError: (message) => transcriptRepository.event(message),
            recordEvent: (event) =>
              voiceSessionEventLog.append({ atMs: Date.now(), ...event }),
          }),
          consentRecordRepository: new FileVoiceConsentRecordRepository(
            resolve(outDir, 'voice-consent.jsonl'),
          ),
          costLimitUsd: voiceConsentOptions.costLimitUsd,
          now: () => Date.now(),
          sleep: new RealSleeper().sleep,
          isStopped: () => control.stopped,
          log: (message) => transcriptRepository.event(message),
          onStopRequested: stopRecordingByVoice,
          onCostLimitReached: stopRecordingAtCostLimit,
          agenda: flagString('voice-agenda') ?? undefined,
          facilitator: facilitatorConfig,
          recorder:
            actualRecorder !== null && recording !== null
              ? {
                  prepare: (
                    actualRecorder as import('../../../domain/usecases/adapter-interfaces/MeetingRecorder').MeetingRecorder
                  ).prepare
                    ? () =>
                        Promise.resolve(
                          (
                            actualRecorder as import('../../../domain/usecases/adapter-interfaces/MeetingRecorder').MeetingRecorder
                          ).prepare?.(recording.outputFilePath),
                        ).then(() => undefined)
                    : undefined,
                  start: () => actualRecorder.start(recording.outputFilePath),
                }
              : undefined,
          conversationRecorder,
          participantDirectory: meetSessionRepository,
        })
      : null;
  let exitCode = 0;
  let facilitationTimer: ReturnType<typeof setInterval> | null = null;
  try {
    if (preJoinOnly) {
      await runPreJoinOnly(
        meetSessionRepository,
        googleCredentialRepository,
        transcriptRepository,
        config,
      );
      return;
    }
    const supervise = new MeetingSuperviseUseCase(
      meetSessionRepository,
      new MeetingJoinAndTranscribeUseCase(
        meetSessionRepository,
        googleCredentialRepository,
        transcriptRepository,
        new MeetJoinDecideUseCase(),
        actualRecorder,
        undefined,
        gate,
      ),
      transcriptRepository,
      new RealSleeper(),
      () => Date.now(),
      () => control.stopped,
      rejoinBackoffMs,
      waitForExistingDevicePollMs,
      actualRecorder,
      new RecordingStopDecideUseCase(),
      runPlan.allowRejoin,
      () => gate?.recordingClosingSpokenAtMs() ?? null,
      voiceConsentOptions.enabled ? 1000 : null,
    );
    if (facilitatorConfig !== null) {
      const started = await waitUntilFacilitatorStart({
        startAtMs: facilitatorConfig.meetingStartAtMs,
        now: () => Date.now(),
        sleep: new RealSleeper().sleep,
        shouldStop: () => control.stopped,
        log: (message) => transcriptRepository.event(message),
      });
      if (!started) {
        return;
      }
    }
    facilitationTimer =
      gate === null
        ? null
        : setInterval(() => {
            gate.tickFacilitation().catch((error: unknown) => {
              transcriptRepository.event(
                `Facilitation failed: ${String(error)}`,
              );
            });
          }, FACILITATION_TICK_MS);
    const superviseResult = await supervise.run({ config });
    for (const line of describeSavedOutputs({
      recordingPath:
        recording === null ? null : resolve(recording.outputFilePath),
      recordingExists:
        recording !== null && existsSync(resolve(recording.outputFilePath)),
      transcriptPath,
      transcriptExists: existsSync(transcriptPath),
    })) {
      process.stdout.write(`${line}\n`);
    }
    if (superviseResult.chatNoticeNotConfirmed) {
      process.stderr.write(
        'Chat notice not confirmed; recording was not started.\n',
      );
      exitCode = 3;
    }
  } finally {
    process.removeListener('SIGINT', onStopSignal);
    process.removeListener('SIGTERM', onStopSignal);
    process.removeListener('SIGHUP', onStopSignal);
    if (facilitationTimer !== null) clearInterval(facilitationTimer);
    try {
      await gate?.close();
    } finally {
      try {
        await actualRecorder?.stop();
      } finally {
        await transcriptRepository.close();
      }
    }
  }
  process.exit(exitCode);
};

main().catch((error) => {
  process.stderr.write(
    `Unhandled error: ${
      error instanceof Error ? (error.stack ?? error.message) : String(error)
    }\n`,
  );
  process.exit(1);
});
