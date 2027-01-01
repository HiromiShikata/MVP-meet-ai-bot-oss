# meet-ai-bot-mvp

A meeting bot that signs into Google, joins a Google Meet, enables the built-in
Japanese live captions, and streams finalized caption lines to local files in
real time so that an AI process can `tail -f` them and react to the meeting as it
happens.

By default the bot does not speak or raise a hand. With
`--chat-message-file`, it sends that fixed notice once immediately after
admission and sends no other chat.

## Architecture

The codebase follows Clean Architecture.

```
src/
  domain/
    entities/                        data shapes (MeetAccount, GoogleCredential, TranscriptLine, MeetControlsState, JoinDecision, MeetingSessionConfig, RecordingConfig, RecordingStopDecision)
    usecases/
      adapter-interfaces/            ports (MeetSessionRepository, GoogleCredentialRepository, TranscriptRepository, MeetingRecorder, TotpGenerator, Sleeper, EnvironmentVariableReader)
      MeetAccountSelectUseCase.ts    resolve the selected account and its require-existing-device value
      MeetJoinDecideUseCase.ts       the join rule (pure decision from controls + require-existing-device)
      MeetingJoinAndTranscribeUseCase.ts  one attempt: sign in, pre-join, decide, join, admit, captions, transcribe
      RecordingStopDecideUseCase.ts  the recording stop rule (hard stop, or other participants gone for aloneStopMs)
      MeetingSuperviseUseCase.ts     self-healing rejoin loop that honors the join rule on every attempt and applies the recording stop rule
  adapter/
    repositories/                    infrastructure implementations of the ports
      PlaywrightMeetSessionRepository.ts   Chromium/Meet driver (join-control detection, mic/cam off, JP captions)
      FileGoogleCredentialRepository.ts credential resolver reading optional files from the account's credentialDir
      MeetParticipantTextParser.ts   pure parsers for the other-participant count and the plain join button label
      FfmpegMeetingRecorder.ts       MeetingRecorder that captures the virtual display and audio sink with ffmpeg and finalizes the mp4
      RecordingProcessHost.ts        adapter-internal port for the recorder's processes (Xvfb, pactl, ffmpeg, files)
      NodeRecordingProcessHost.ts    child_process implementation of RecordingProcessHost
      FileTranscriptRepository.ts    append-only jsonl + text + stdout sink
      NodeTotpGenerator.ts           RFC 6238 TOTP generator
      RealSleeper.ts, NodeEnvironmentVariableReader.ts
    entry-points/cli/
      index.ts                       argument parsing, dependency composition, run loop, signal handling
      accounts.ts                    account registry parsed from the MEET_ACCOUNTS_FILE JSON file
      resolveRecordingOptions.ts     --record option parsing into a RecordingConfig
```

The domain layer depends only on port interfaces. Infrastructure (Playwright,
the filesystem, the process environment, crypto) lives behind those ports in
`src/adapter/repositories`.

## Domain entities

```mermaid
erDiagram
  MeetAccount {
    string key
    string email
    string profileDir
    string profileDirectoryName
    boolean requireExistingDeviceDefault
    string credentialDir
    boolean voiceConsentEnabled
  }
  GoogleCredential {
    string email
    string password
    string totpSecret
  }
  MeetingSessionConfig {
    string meetUrl
    boolean requireExistingDevice
    number maxDurationMs
    number admissionTimeoutMs
  }
  RecordingConfig {
    string outputFilePath
    number aloneStopMs
    number hardStopAtMs
  }
  RecordingStopDecision {
    string action
    string reason
  }
  MeetControlsState {
    boolean existingDeviceJoinAvailable
    boolean loneJoinAvailable
    boolean plainJoinAvailable
    number otherParticipantCount
  }
  JoinDecision {
    string action
    string via
    string reason
  }
  TranscriptLine {
    string timestamp
    string speaker
    string text
  }
  MeetAccount ||--|| MeetingSessionConfig : "configures"
  MeetAccount ||--|| GoogleCredential : "resolves"
  MeetControlsState ||--|| JoinDecision : "decides"
  MeetingSessionConfig ||--o{ TranscriptLine : "produces"
  MeetingSessionConfig ||--o| RecordingConfig : "records with"
  RecordingConfig ||--|| RecordingStopDecision : "decides stop"
```

## Accounts

Google join mode is account-selectable. The account registry is not part of this
repository: it is a JSON file named by the `MEET_ACCOUNTS_FILE` environment
variable (or left unset, in which case every `--account` value is rejected). Select
an account with `--account <key>` (or `MEET_ACCOUNT`). Each account has its own
persistent Chrome profile so a separate authenticated session is kept per account.

Example registry (`meet-accounts.json`, all values are placeholders):

```json
[
  {
    "key": "example-a",
    "email": "account-a@example.com",
    "profileDir": "/path/to/.meet-ai-bot/example-a-profile",
    "requireExistingDeviceDefault": true,
    "credentialDir": "/path/to/.meet-ai-bot/credentials/example-a"
  },
  {
    "key": "example-b",
    "email": "account-b@example.com",
    "profileDir": "/path/to/.meet-ai-bot/shared-chrome",
    "profileDirectoryName": "example-b",
    "requireExistingDeviceDefault": false,
    "voiceConsentEnabled": false
  }
]
```

| Field                          | Required             | Meaning                                                         |
| ------------------------------ | -------------------- | --------------------------------------------------------------- |
| `key`                          | yes                  | Value passed to `--account`; keys must be unique                |
| `email`                        | yes                  | Login email used when no other source supplies one              |
| `profileDir`                   | yes                  | Chrome user-data directory of the persistent profile            |
| `profileDirectoryName`         | no                   | Chrome `--profile-directory` inside `profileDir`                |
| `requireExistingDeviceDefault` | no (default `false`) | Per-account default of the join rule below                      |
| `credentialDir`                | no (default none)    | Directory holding the optional credential files described below |
| `voiceConsentEnabled`          | no (default `false`) | Allows `--voice-consent-mode` for this account                  |

The registry holds no secrets. Set `requireExistingDeviceDefault` to `true` for
accounts whose meetings must never be joined by a lone join.
`--account` is required in google join mode.

### Credentials (never committed here)

The persistent profile is the primary authentication. As a fresh-login fallback
and as the 2-step (2FA) source, credentials are read at run time. Files are read
from the account's `credentialDir`, which is kept outside this repository:

```
<credentialDir>/email
<credentialDir>/password
<credentialDir>/tb
```

`tb` holds a base32 TOTP secret. The login email is taken from `email` when
present, otherwise from the account `email` in the registry. The resolver fails
safe: if a file is missing or empty it logs a clear event (without the secret
value) and continues relying on the persistent profile. Explicit environment
variables always take precedence over the files: `MEET_GOOGLE_EMAIL`,
`MEET_GOOGLE_PASSWORD`, `MEET_GOOGLE_TOTP_SECRET`. No secret value is ever written
to the transcript files or printed in plaintext.

## Join rule (`--require-existing-device`)

Google Meet offers different pre-join controls depending on whether the selected
account is already present in the meeting from another device:

- "このデバイスでも参加" (Join on this device too): the account is already in the
  meeting from another device (a legitimate 2nd-device join).
- only "今すぐ参加" (Join now): the account is not already present; joining would
  be a lone join.

When `--require-existing-device true` (the default for accounts configured with
`requireExistingDeviceDefault: true`): the bot joins only when the 2nd-device control is present, and it
refuses a lone join, waiting and re-checking instead. This prevents the
auto-rejoin supervisor from lone-rejoining a meeting after the owner has
left. When `--require-existing-device false`: the bot joins via whichever
direct-join control is present, preferring the 2nd-device control.

In every mode the bot never clicks "このデバイスに切り替える" (switch to this
device), which would kick the other device out of the call. The rule is honored
by both the initial join and the auto-rejoin supervisor loop. The
`--require-existing-device` flag (or `MEET_REQUIRE_EXISTING_DEVICE`) overrides the
per-account default.

## Recording (`--record`)

`--record` records the meeting screen and the audio of all participants to
`<out-dir>/meet-recording.mp4`. Recording captures the virtual display (Xvfb) and
the PulseAudio/PipeWire sink with ffmpeg. Captions are also written to `<out-dir>/transcript.txt`; events are excluded from that
file. In voice-consent mode `transcript.txt` instead holds one `[time] name: text`
line per utterance of the conversation log, with the time from the start of the
recording when there is one. Meeting audio is captured from what Meet plays in its tab, so the host
must have an audio output device (for example a PulseAudio/PipeWire sink); on a
host without one, `pactl load-module module-null-sink sink_name=meetbot`
provides it, otherwise the recording's audio track is silent.

In default mode, when
`--chat-message-file` is supplied, its contents are posted exactly once after
admission. The file is only accepted together with `--record`.

Join rule while recording (applies to the initial join and every rejoin):

- When a plain join button is offered (`参加`, `今すぐ参加`, `Join`, `Join now`),
  the bot joins with it, and only when at least one other participant is already
  shown on the pre-join screen. Otherwise it waits and re-checks.
- When the pre-join screen offers only request-to-join ("参加をリクエスト",
  `Ask to join`), the bot sends the request and enters only once the host admits
  it. The pre-join screen does not list the participants in that case, so the
  bot does not wait for another participant. The chat notice is posted and
  recording starts only after admission; when the host does not admit the bot
  before the admission timeout, nothing is posted and nothing is recorded.
- The bot never clicks "このデバイスに切り替える" and never clicks
  "このデバイスでも参加".
- The chat notice is posted in the in-call chat of either form Meet renders: the
  `chat.google.com` iframe, or the main-frame `メッセージを送信` textarea used
  when the meeting is hosted by another organization or a personal account.
- The camera stays off. Only voice-consent mode leaves the microphone on.
- In voice-consent mode, the recording also contains the bot's own voice.
- `--require-existing-device` is ignored while recording.

Stop conditions, whichever comes first:

- all other participants have been gone for `--record-alone-stop-minutes`
  minutes (default 10), measured from the last time another participant was seen;
- the hard-stop time `--record-hard-stop-at` is reached (an ISO 8601 timestamp
  with an explicit offset or `Z`, for example `2026-12-10T18:30:00+09:00`; no hard
  stop when absent).

The command exits with status 0 when the meeting ends or after the other
participants have been absent for `--record-alone-stop-minutes` (default 10).
On exit it prints `Recording file: <absolute mp4 path>` and
`Transcript file: <absolute transcript path>`.
It exits with status 3 when the chat notice is not confirmed and recording is not started.

The bot always finalizes a playable `meet-recording.mp4` on any exit, including
SIGINT and SIGTERM. If the finalize step fails, the raw capture
`meet-recording.mkv` is kept next to it.

Example:

```bash
node bin/adapter/entry-points/cli/index.js https://meet.google.com/xxx-xxxx-xxx --account example-a --out-dir ./out --record --record-alone-stop-minutes 5 --record-hard-stop-at 2026-12-10T18:30:00+09:00
```

Put the URL before any flag that has no value (such as `--record`); a token after
such a flag is read as that flag's value. Alternatively pass the URL with `--url`.

## Using an already running Chrome (`MEET_CHROME_CDP_ENDPOINT`)

By default the bot launches its own Chrome. When `MEET_CHROME_CDP_ENDPOINT` is
set, it connects to a Chrome that is already running (for example one that is
already signed in to the bot's Google account) through the Chrome DevTools
Protocol, opens a new window for the meeting, and with `--record` records that
window.

```bash
google-chrome --remote-debugging-port=9222 --user-data-dir=/path/to/profile

MEET_CHROME_CDP_ENDPOINT=http://127.0.0.1:9222 \
  node bin/adapter/entry-points/cli/index.js https://meet.google.com/xxx-xxxx-xxx --account example-a --record
```

- The video comes from the bot's tab only. The audio is mixed from the
  `meet_mic.monitor` and `meet_speaker.monitor` PulseAudio/PipeWire sources, so
  these virtual devices must exist and the Chrome must use them.
- At the end of the run the bot closes only the tab it opened. It never closes
  the browser or its other tabs.
- The DevTools endpoint gives full control of that Chrome. Keep it bound to
  localhost.

## Requirements

- Node.js >= 18.
- `npm ci` then `npx playwright install chromium`.
- For `--record`: `ffmpeg` with x11grab, pulse and libx264 support, `Xvfb`, and
  a running PulseAudio-compatible server (PulseAudio or PipeWire's
  `pipewire-pulse`). Voice-consent mode creates the `meet_mic` and
  `meet_speaker` virtual devices through PipeWire.
- On a headless server, real joins run inside a virtual display (Xvfb) with
  `--headful` / `MEET_HEADFUL=1`, which Google sign-in requires to pass bot
  detection.

## Build and run

```bash
npm ci && npm run build
npx playwright install chromium
node bin/adapter/entry-points/cli/index.js <Meet URL> --account example-a --record --out-dir <dir> --chat-message-file <file>
```

The command writes `<dir>/meet-recording.mp4` and `<dir>/transcript.txt`.

## Usage

```bash
# Google join for a selected account (production path). --account is required.
node bin/adapter/entry-points/cli/index.js https://meet.google.com/xxx-xxxx-xxx --account example-a

# Override the join rule for this run:
node bin/adapter/entry-points/cli/index.js https://meet.google.com/xxx-xxxx-xxx --account example-a --require-existing-device false

# Verification-only: reach the pre-join screen, turn off mic/cam, and exit
# WITHOUT requesting to join:
node bin/adapter/entry-points/cli/index.js https://meet.google.com/xxx-xxxx-xxx --account example-a --pre-join-only
```

### Consuming the live stream

```bash
tail -f meet-stream.jsonl   # one JSON object per line: {timestamp, speaker, text}
tail -f meet-stream.txt     # [2026-07-17T07:00:00.000Z] Alice: hello everyone
```

## Options

| CLI flag                      | Env var                          | Default             | Meaning                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | -------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<url>` / `--url`             | `MEET_URL`                       | (required)          | Google Meet URL                                                                                                                                                                                                                                                                                                                                                                                      |
| `--account`                   | `MEET_ACCOUNT`                   | (required)          | A `key` from the registry in `MEET_ACCOUNTS_FILE`                                                                                                                                                                                                                                                                                                                                                    |
| `--require-existing-device`   | `MEET_REQUIRE_EXISTING_DEVICE`   | per-account default | `true`/`false` join rule                                                                                                                                                                                                                                                                                                                                                                             |
| `--jsonl`                     | `MEET_JSONL`                     | `meet-stream.jsonl` | JSONL output path                                                                                                                                                                                                                                                                                                                                                                                    |
| `--txt`                       | `MEET_TXT`                       | `meet-stream.txt`   | Text output path                                                                                                                                                                                                                                                                                                                                                                                     |
| `--out-dir`                   | `MEET_OUT_DIR`                   | cwd                 | Base dir for outputs                                                                                                                                                                                                                                                                                                                                                                                 |
| `--screenshot-dir`            | `MEET_SCREENSHOT_DIR`            | `./screenshots`     | Screenshot dir                                                                                                                                                                                                                                                                                                                                                                                       |
| `--admission-timeout-ms`      | `MEET_ADMISSION_TIMEOUT_MS`      | `120000`            | Wait for host admit                                                                                                                                                                                                                                                                                                                                                                                  |
| `--max-duration-ms`           | `MEET_MAX_DURATION_MS`           | `0` (until stopped) | Auto-stop after N ms                                                                                                                                                                                                                                                                                                                                                                                 |
| `--headful`                   | `MEET_HEADFUL`                   | off                 | Show the window (Xvfb only)                                                                                                                                                                                                                                                                                                                                                                          |
| `--pre-join-only`             | `MEET_PRE_JOIN_ONLY`             | off                 | Stop at pre-join screen                                                                                                                                                                                                                                                                                                                                                                              |
| `--record`                    | `MEET_RECORD`                    | off                 | Record screen and audio to `<out-dir>/meet-recording.mp4`                                                                                                                                                                                                                                                                                                                                            |
| `--chat-message-file`         | `MEET_CHAT_MESSAGE_FILE`         | none                | Read the one fixed notice to post once after admission; requires `--record`                                                                                                                                                                                                                                                                                                                          |
| `--record-alone-stop-minutes` | `MEET_RECORD_ALONE_STOP_MINUTES` | `10`                | Stop recording after the other participants were gone this many minutes (positive integer)                                                                                                                                                                                                                                                                                                           |
| `--record-hard-stop-at`       | `MEET_RECORD_HARD_STOP_AT`       | none                | Stop recording at this ISO 8601 timestamp (explicit offset or `Z`)                                                                                                                                                                                                                                                                                                                                   |
| `--voice-consent-mode`        | (none)                           | off                 | Join the account (it must set `voiceConsentEnabled`) with virtual PipeWire devices, without a chat notice or re-join                                                                                                                                                                                                                                                                                 |
| `--voice-cost-limit-usd`      | (none)                           | none                | Positive USD limit required when voice-consent mode is enabled                                                                                                                                                                                                                                                                                                                                       |
| `--facilitator-config`        | (none)                           | none                | JSON file with the facilitator name, company, meeting start and end (ISO 8601 UTC), agenda hand-offs, optional time announcements, `botSpeakerName`, `internalSpeakerNames`, `externalSpeakerNames`, optional `botImagePath` (an existing PNG or JPEG shown in the bot's meeting camera), and optional `voice` plus `lines` entries keyed by facilitator scene; voice-consent mode requires the file |
| `--transcribe`                | (none)                           | accepted            | No effect; voice-consent mode waits for approval before transcription                                                                                                                                                                                                                                                                                                                                |
| (env only)                    | `MEET_ACCOUNTS_FILE`             | none                | Path of the JSON account registry (see Accounts)                                                                                                                                                                                                                                                                                                                                                     |
| (env only)                    | `MEET_GOOGLE_EMAIL`              | account default     | Override login email                                                                                                                                                                                                                                                                                                                                                                                 |
| (env only)                    | `MEET_GOOGLE_PASSWORD`           | resolver fallback   | Override fresh-login password                                                                                                                                                                                                                                                                                                                                                                        |
| (env only)                    | `MEET_GOOGLE_TOTP_SECRET`        | resolver fallback   | Override base32 TOTP for 2FA                                                                                                                                                                                                                                                                                                                                                                         |
| (env only)                    | `MEET_REJOIN_BACKOFF_MS`         | `3000`              | Backoff between rejoin attempts                                                                                                                                                                                                                                                                                                                                                                      |
| (env only)                    | `MEET_EXISTING_DEVICE_POLL_MS`   | `20000`             | Re-check interval while waiting for the 2nd-device condition                                                                                                                                                                                                                                                                                                                                         |

Voice-consent mode is off by default. It requires an account whose registry entry sets
`voiceConsentEnabled: true`. When enabled, the bot joins that account with
virtual PipeWire devices, posts no chat notice, makes no re-join, and asks aloud before recording.
Use only for approved trials with Chrome and `pw-dump`, `pw-cli`, and `pw-link` installed. Set `OPENAI_API_KEY` and supply
`--voice-cost-limit-usd`. GPT-Live processes audio to obtain consent before
recording. The bot first asks 「議事録の作成のために録画と文字起こしを行って良いでしょうか？」.
It records and captions only when that is approved. An answer that names only
recording (for example 「録画してください」) allows recording alone; the bot then asks
「では文字起こしはよろしいでしょうか？」 once, and nothing is recorded or captioned before that
second answer. After a refusal it asks 「では文字起こしはよろしいでしょうか？」 and, when approved,
captions without recording. A refusal to both ends the attempt. Each answer is saved to `voice-consent.jsonl`
with the question it answers. It asks once more after an unclear reply or 30 seconds of
silence. A complete answer that is clear for the question asked gets its reply 0.3 seconds
after the later of the voice stop and the transcript; a partial or unclear answer waits
1.5 seconds of quiet as before, and a participant who starts speaking again holds the reply
until the next quiet moment. The bot introduces itself with the facilitator name and company from
`--facilitator-config` and says it is a robot when asked. The voice session
uses a duration-based cost estimate, not a provider-enforced spending cap.

Measured on commit a84db0b in internal meetings, before the changes that followed, the time from the end
of a participant's voice to the start of the bot's voice was: answers 1.62 to 2.83 seconds; a request to
move to the next item 2.45 seconds; consent accepted 2.53 seconds; recording refused 3.35 seconds;
transcription accepted 4.89 seconds; both refused 2.95 seconds; a request to stop the recording during
the meeting 3.43 seconds. The closing started 1.82 seconds after the scheduled end, and the recording ended
1.84 to 2.16 seconds after the last participant left.
The facilitator runs the timeline from `--facilitator-config` during the meeting: it
greets before the consent question, waits until `meetingStartAtMs` before joining,
announces the remaining time `timeAnnouncementMinutesBeforeEnd` minutes before the end
(defaults 10 and 5), hands off the next agenda item when a participant asks for the
next item (「次の議題」「次へ」), and reads the closing at the end. The default greeting is
「おはようございます。本日の進行を担当します。」 when the meeting starts from 05:00 to 09:59 in Japan
time, 「こんばんは。本日の進行を担当します。」 from 18:00 to 04:59, and
「こんにちは。本日の進行を担当します。」 otherwise; a `greetingText` in the config replaces all three.
A configured `voice` and configured `lines` replace the default wording only; the timing and rules below apply
to the configured wording unchanged, and a line that is not configured keeps the default wording.
It holds each line back so it does not talk over a participant:
- The remaining-time announcement waits for 1.5 seconds of quiet after the last speech.
- The closing waits for 0.7 seconds of quiet after the last participant speech, starts once the
  meeting end time has passed, and is not spoken while an answer is owed, a participant is
  speaking, or the bot's voice is playing. After the bot's voice ends, the closing waits 0.4 seconds
  when the bot's last answer ends a sentence, and 1.0 second otherwise. A short pause inside the
  participant's speech or the bot's answer does not release it. If a participant starts speaking
  while the closing is playing, the closing stops without an apology and is repeated in full at
  the next quiet moment; it counts as done only after the full text has been spoken.
  While a recording runs, the closing is one utterance followed by 「録画は、皆様のご退出とともに終了いたします。」;
  the sentence is not added when the recording was refused or stopped by voice. A cut-off closing is
  repeated from its first word, including that sentence.
- A next-item reply is sent at the first 50 millisecond tick after the participant's voice has
  stopped and the transcript completes the request, with no extra wait after the voice stop. A
  participant who resumes speaking holds it again. It is not spoken while the participant is
  speaking, or while the bot's voice is playing or ended less than 1.0 second earlier, including
  a short pause inside either one.
An announcement or closing that is due is sent as soon as the quiet rule above holds, without
waiting for the transcript settle period again. A line that is due while a participant starts
speaking is not sent; it is sent at the next moment that has 1.5 seconds of quiet (0.7 seconds
of quiet for the closing).
Every facilitation line sent is recorded in the voice session event log as
`local.facilitation_speech.sent`, with its text, its delivery kind, and the time it was sent.
The facilitator checks the conversation every 50 milliseconds. It never posts in chat.
Consent is attributed to the speaker of the Meet caption row that carries the answer.
The bot's own name is taken from `botSpeakerName`; `internalSpeakerNames` is the list of
speaker names supplied by the caller. An empty or missing list makes voice-consent mode refuse to
start. `externalSpeakerNames` is the list of invitee display names supplied by the caller.
Names are matched after NFKC normalization, case folding, and whitespace removal, regardless of word order; spaced and unspaced forms match. The bounded search gives up on very long ambiguous names. A speaker matching an `externalSpeakerNames` entry and no `internalSpeakerNames` or `botSpeakerName` entry is external. A speaker matching an internal name only is internal; a speaker matching both lists or neither list is unidentified. A guest whose meeting display name matches no supplied external name is never recorded.
Recording starts only when at least one external participant approves and nobody refuses; transcription-only starts the same way after a
refusal to recording. An answer with no caption, or with an unidentified speaker, is
unclear: it is asked once more and never starts recording. Each record in
`voice-consent.jsonl` names the participant class and the speaker name that gave the answer.
A voice request or a matching caption from a non-bot speaker to stop recording or transcription
(for example 「録画を止めてください」 or 「文字起こしを止めてください」) stops both and
deletes the recording and transcript files written by the run. Captions can trigger this after
the voice session closes. The consent record is kept.

## Container image

The bot runs as a Linux amd64 container (Chromium, PipeWire with its PulseAudio socket, Xvfb and ffmpeg are inside the image). The image is built on pull requests by the `container-image` workflow; nothing is pushed to a registry.

```bash
docker build --platform linux/amd64 -t meet-ai-bot:local .

# CLI help (exit 0)
docker run --rm --platform linux/amd64 meet-ai-bot:local --help

# Self-check: creates meet_speaker, meet_mic and their sources, launches headful Chromium on Xvfb, then exits 0. It does not sign in or join a meeting.
docker run --rm --platform linux/amd64 --shm-size=1g meet-ai-bot:local self-check

# Run the CLI with the same arguments as the Usage section (the container writes into /out)
docker run --rm --platform linux/amd64 --shm-size=1g -v "$PWD/out:/out" -w /out meet-ai-bot:local <Meet URL> --account example-a --record
```

The entrypoint (`docker/entrypoint.sh`) starts the D-Bus session bus, PipeWire,
pipewire-pulse, WirePlumber and Xvfb on display `:99`, waits until the audio
graph answers, then runs `self-check` or the CLI with the container arguments.
The image includes Debian bookworm's ffmpeg package, which provides the pulse
input used by the recorders. Voice-consent mode creates the `meet_mic` and
`meet_speaker` virtual devices before launching the browser. Pass
`--shm-size=1g` so Chromium has enough shared memory.

The smoke test that builds the image and runs both checks is `scripts/container-smoke-test.sh`.

## Tests

```bash
npm test          # jest, no network, no browser
npm run typecheck # tsc --noEmit
npm run lint      # eslint
```

The suite covers account selection, the join-rule decision, the join and
supervisor use cases (with a fake Meet session that proves the bot never
lone-rejoins a meeting), the TOTP generator against the RFC 6238
vectors, the credential resolver (full / email-only / missing store, and
environment override), the append-only transcript sink, the recording join rule,
the recording stop rule, the participant-text parsers, the ffmpeg recorder
(against a fake process host), and the `--record` option parsing.
