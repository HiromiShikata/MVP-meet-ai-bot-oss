import { VoiceConsentEvent } from '../entities/VoiceConsentEvent';
import { VoiceConsentState } from '../entities/VoiceConsentState';
import {
  VoiceConsentDecideUseCase,
  VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS,
} from './VoiceConsentDecideUseCase';

describe('VoiceConsentDecideUseCase', () => {
  it('starts by asking once at the supplied time', () => {
    expect(new VoiceConsentDecideUseCase().startAsking(1234)).toEqual({
      phase: 'asking',
      askedAtMs: 1234,
      askCount: 1,
    });
  });

  it('applies the consent state machine for replies and elapsed time', () => {
    const useCase = new VoiceConsentDecideUseCase();
    const cases: Array<{
      name: string;
      state: VoiceConsentState;
      event: VoiceConsentEvent;
      expected: VoiceConsentState;
    }> = [
      {
        name: 'ok grants recording',
        state: { phase: 'asking', askedAtMs: 100, askCount: 1 },
        event: { kind: 'reply', reply: 'ok', utterance: 'yes', atMs: 200 },
        expected: { phase: 'granted', decidedAtMs: 200, utterance: 'yes' },
      },
      {
        name: 'first refusal is final',
        state: { phase: 'asking', askedAtMs: 100, askCount: 1 },
        event: { kind: 'reply', reply: 'refused', utterance: 'no', atMs: 200 },
        expected: { phase: 'refused', decidedAtMs: 200, utterance: 'no' },
      },
      {
        name: 'second refusal is final',
        state: { phase: 'asking', askedAtMs: 100, askCount: 2 },
        event: { kind: 'reply', reply: 'refused', utterance: 'no', atMs: 200 },
        expected: { phase: 'refused', decidedAtMs: 200, utterance: 'no' },
      },
      {
        name: 'unclear answer asks once more',
        state: { phase: 'asking', askedAtMs: 100, askCount: 1 },
        event: {
          kind: 'reply',
          reply: 'unclear',
          utterance: 'maybe',
          atMs: 200,
        },
        expected: { phase: 'asking', askedAtMs: 200, askCount: 2 },
      },
      {
        name: 'unclear answer twice prevents recording',
        state: { phase: 'asking', askedAtMs: 100, askCount: 2 },
        event: {
          kind: 'reply',
          reply: 'unclear',
          utterance: 'maybe',
          atMs: 200,
        },
        expected: {
          phase: 'not-recorded',
          decidedAtMs: 200,
          reason: 'unclear',
          utterance: 'maybe',
        },
      },
      {
        name: 'no answer for thirty seconds asks once more',
        state: { phase: 'asking', askedAtMs: 100, askCount: 1 },
        event: {
          kind: 'time-passed',
          nowMs: 100 + VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS,
        },
        expected: {
          phase: 'asking',
          askedAtMs: 100 + VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS,
          askCount: 2,
        },
      },
      {
        name: 'answer after the first timeout can grant recording',
        state: { phase: 'asking', askedAtMs: 100, askCount: 2 },
        event: { kind: 'reply', reply: 'ok', utterance: 'yes', atMs: 30200 },
        expected: { phase: 'granted', decidedAtMs: 30200, utterance: 'yes' },
      },
      {
        name: 'no answer for thirty seconds twice prevents recording',
        state: { phase: 'asking', askedAtMs: 100, askCount: 2 },
        event: {
          kind: 'time-passed',
          nowMs: 100 + VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS,
        },
        expected: {
          phase: 'not-recorded',
          decidedAtMs: 100 + VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS,
          reason: 'no-answer',
          utterance: null,
        },
      },
      {
        name: 'less than thirty seconds changes nothing',
        state: { phase: 'asking', askedAtMs: 100, askCount: 1 },
        event: {
          kind: 'time-passed',
          nowMs: 100 + VOICE_CONSENT_NO_ANSWER_TIMEOUT_MS - 1,
        },
        expected: { phase: 'asking', askedAtMs: 100, askCount: 1 },
      },
      {
        name: 'refusal after an unclear answer is final',
        state: { phase: 'asking', askedAtMs: 200, askCount: 2 },
        event: {
          kind: 'reply',
          reply: 'refused',
          utterance: 'stop',
          atMs: 300,
        },
        expected: { phase: 'refused', decidedAtMs: 300, utterance: 'stop' },
      },
    ];
    for (const testCase of cases) {
      expect(
        useCase.run({ state: testCase.state, event: testCase.event }),
      ).toEqual(testCase.expected);
    }
  });

  it('leaves every terminal state unchanged for every event', () => {
    const useCase = new VoiceConsentDecideUseCase();
    const events: VoiceConsentEvent[] = [
      { kind: 'reply', reply: 'ok', utterance: 'yes', atMs: 500 },
      { kind: 'time-passed', nowMs: 50000 },
    ];
    const states: VoiceConsentState[] = [
      { phase: 'granted', decidedAtMs: 1, utterance: 'yes' },
      { phase: 'refused', decidedAtMs: 2, utterance: 'no' },
      {
        phase: 'not-recorded',
        decidedAtMs: 3,
        reason: 'no-answer',
        utterance: null,
      },
    ];
    for (const state of states) {
      for (const event of events) {
        expect(useCase.run({ state, event })).toBe(state);
      }
    }
  });
});
