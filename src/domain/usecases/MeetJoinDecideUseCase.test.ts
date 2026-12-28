import { MeetControlsState } from '../entities/MeetControlsState';
import { MeetJoinDecideUseCase } from './MeetJoinDecideUseCase';

describe('MeetJoinDecideUseCase', () => {
  const useCase = new MeetJoinDecideUseCase();

  it('refuses a lone join when require-existing-device is set and the account is not present elsewhere', async () => {
    const decision = await useCase.run({
      controls: {
        existingDeviceJoinAvailable: false,
        loneJoinAvailable: true,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      requireExistingDevice: true,
      recordingRequested: false,
    });
    expect(decision.action).toBe('wait');
    expect(decision.via).toBeNull();
  });

  it('joins via the existing device when available and require-existing-device is set', async () => {
    const decision = await useCase.run({
      controls: {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: false,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      requireExistingDevice: true,
      recordingRequested: false,
    });
    expect(decision.action).toBe('join');
    expect(decision.via).toBe('existing-device');
  });

  it('prefers the existing-device join when require-existing-device is not set', async () => {
    const decision = await useCase.run({
      controls: {
        existingDeviceJoinAvailable: true,
        loneJoinAvailable: true,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      requireExistingDevice: false,
      recordingRequested: false,
    });
    expect(decision.action).toBe('join');
    expect(decision.via).toBe('existing-device');
  });

  it('joins via lone when only lone is available and require-existing-device is not set', async () => {
    const decision = await useCase.run({
      controls: {
        existingDeviceJoinAvailable: false,
        loneJoinAvailable: true,
        plainJoinAvailable: false,
        askToJoinAvailable: false,
        otherParticipantCount: null,
      },
      requireExistingDevice: false,
      recordingRequested: false,
    });
    expect(decision.action).toBe('join');
    expect(decision.via).toBe('lone');
  });

  it('waits when no join control is available regardless of the flag', async () => {
    for (const requireExistingDevice of [true, false]) {
      const decision = await useCase.run({
        controls: {
          existingDeviceJoinAvailable: false,
          loneJoinAvailable: false,
          plainJoinAvailable: false,
          askToJoinAvailable: false,
          otherParticipantCount: null,
        },
        requireExistingDevice,
        recordingRequested: false,
      });
      expect(decision.action).toBe('wait');
      expect(decision.via).toBeNull();
    }
  });

  describe('when recording is requested', () => {
    const waitPlainReason =
      'recording joins only with the plain join button or an ask-to-join request; switch-to-this-device and join-on-this-device-too are never used';
    const waitOthersReason =
      'recording joins only after at least one other participant is in the call';

    it.each<
      [
        string,
        {
          existingDeviceJoinAvailable: boolean;
          loneJoinAvailable: boolean;
          askToJoinAvailable: boolean;
          plainJoinAvailable: boolean;
          otherParticipantCount: number | null;
        },
        boolean,
        { action: 'join' | 'wait'; via: 'plain' | null; reason: string },
      ]
    >([
      [
        'waits without the plain join button even with existing-device and lone controls',
        {
          existingDeviceJoinAvailable: true,
          loneJoinAvailable: true,
          plainJoinAvailable: false,
          askToJoinAvailable: false,
          otherParticipantCount: 3,
        },
        false,
        { action: 'wait', via: null, reason: waitPlainReason },
      ],
      [
        'waits without the plain join button when require-existing-device is set',
        {
          existingDeviceJoinAvailable: true,
          loneJoinAvailable: false,
          plainJoinAvailable: false,
          askToJoinAvailable: false,
          otherParticipantCount: 1,
        },
        true,
        { action: 'wait', via: null, reason: waitPlainReason },
      ],
      [
        'waits when the participant count is unknown',
        {
          existingDeviceJoinAvailable: false,
          loneJoinAvailable: false,
          plainJoinAvailable: true,
          askToJoinAvailable: false,
          otherParticipantCount: null,
        },
        false,
        { action: 'wait', via: null, reason: waitOthersReason },
      ],
      [
        'waits when nobody else is in the call',
        {
          existingDeviceJoinAvailable: false,
          loneJoinAvailable: false,
          plainJoinAvailable: true,
          askToJoinAvailable: false,
          otherParticipantCount: 0,
        },
        false,
        { action: 'wait', via: null, reason: waitOthersReason },
      ],
      [
        'joins plain when one other participant is present',
        {
          existingDeviceJoinAvailable: false,
          loneJoinAvailable: false,
          plainJoinAvailable: true,
          askToJoinAvailable: false,
          otherParticipantCount: 1,
        },
        false,
        {
          action: 'join',
          via: 'plain',
          reason:
            'plain join button is available and another participant is already in the call',
        },
      ],
      [
        'joins plain even when existing-device and lone controls exist and require-existing-device is set',
        {
          existingDeviceJoinAvailable: true,
          loneJoinAvailable: true,
          plainJoinAvailable: true,
          askToJoinAvailable: false,
          otherParticipantCount: 4,
        },
        true,
        {
          action: 'join',
          via: 'plain',
          reason:
            'plain join button is available and another participant is already in the call',
        },
      ],
    ])('%s', async (_name, controls, requireExistingDevice, expected) => {
      const decision = await useCase.run({
        controls,
        requireExistingDevice,
        recordingRequested: true,
      });
      expect(decision).toEqual(expected);
    });
  });

  it('ignores the plain join button when recording is not requested', async () => {
    const decision = await useCase.run({
      controls: {
        existingDeviceJoinAvailable: false,
        loneJoinAvailable: false,
        plainJoinAvailable: true,
        askToJoinAvailable: false,
        otherParticipantCount: 2,
      },
      requireExistingDevice: false,
      recordingRequested: false,
    });
    expect(decision.action).toBe('wait');
    expect(decision.via).toBeNull();
  });
});

describe('MeetJoinDecideUseCase ask-to-join', () => {
  const useCase = new MeetJoinDecideUseCase();
  const base: MeetControlsState = {
    existingDeviceJoinAvailable: false,
    loneJoinAvailable: false,
    plainJoinAvailable: false,
    askToJoinAvailable: true,
    otherParticipantCount: null,
  };
  const cases: {
    name: string;
    controls: Partial<MeetControlsState>;
    requireExistingDevice: boolean;
    recordingRequested: boolean;
    expectedAction: 'join' | 'wait';
    expectedVia: 'ask' | 'existing-device' | 'plain' | 'lone' | null;
    expectedReason?: string;
  }[] = [
    {
      name: 'requests to join when only ask-to-join is offered and recording is requested',
      controls: {},
      requireExistingDevice: false,
      recordingRequested: true,
      expectedAction: 'join',
      expectedVia: 'ask',
    },
    {
      name: 'waits with no join control when only ask-to-join is offered and recording is not requested',
      controls: {},
      requireExistingDevice: false,
      recordingRequested: false,
      expectedAction: 'wait',
      expectedVia: null,
      expectedReason: 'no join control is available',
    },
    {
      name: 'does not request to join when require-existing-device is set',
      controls: {},
      requireExistingDevice: true,
      recordingRequested: false,
      expectedAction: 'wait',
      expectedVia: null,
    },
    {
      name: 'prefers the plain join button over ask-to-join when recording',
      controls: { plainJoinAvailable: true, otherParticipantCount: 1 },
      requireExistingDevice: false,
      recordingRequested: true,
      expectedAction: 'join',
      expectedVia: 'plain',
    },
    {
      name: 'waits when neither a join control nor ask-to-join is offered',
      controls: { askToJoinAvailable: false },
      requireExistingDevice: false,
      recordingRequested: true,
      expectedAction: 'wait',
      expectedVia: null,
    },
  ];

  it.each(cases)(
    '$name',
    async ({
      controls,
      requireExistingDevice,
      recordingRequested,
      expectedAction,
      expectedVia,
      expectedReason,
    }) => {
      const decision = await useCase.run({
        controls: { ...base, ...controls },
        requireExistingDevice,
        recordingRequested,
      });

      expect(decision.action).toBe(expectedAction);
      expect(decision.via).toBe(expectedVia);
      if (expectedReason !== undefined) {
        expect(decision.reason).toBe(expectedReason);
      }
    },
  );
});
