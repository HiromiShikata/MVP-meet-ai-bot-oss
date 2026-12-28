import { JoinDecision } from '../entities/JoinDecision';
import { MeetControlsState } from '../entities/MeetControlsState';

export class MeetJoinDecideUseCase {
  run = async (input: {
    controls: MeetControlsState;
    requireExistingDevice: boolean;
    recordingRequested: boolean;
  }): Promise<JoinDecision> => {
    if (input.recordingRequested) {
      if (!input.controls.plainJoinAvailable) {
        if (input.controls.askToJoinAvailable && !input.requireExistingDevice) {
          return {
            action: 'join',
            via: 'ask',
            reason:
              'only ask-to-join is offered; the request is sent and the bot enters only once the host admits it',
          };
        }
        return {
          action: 'wait',
          via: null,
          reason:
            'recording joins only with the plain join button or an ask-to-join request; switch-to-this-device and join-on-this-device-too are never used',
        };
      }
      if (
        input.controls.otherParticipantCount === null ||
        input.controls.otherParticipantCount < 1
      ) {
        return {
          action: 'wait',
          via: null,
          reason:
            'recording joins only after at least one other participant is in the call',
        };
      }
      return {
        action: 'join',
        via: 'plain',
        reason:
          'plain join button is available and another participant is already in the call',
      };
    }
    if (input.requireExistingDevice) {
      if (input.controls.existingDeviceJoinAvailable) {
        return {
          action: 'join',
          via: 'existing-device',
          reason: 'account is present in the meeting from another device',
        };
      }
      return {
        action: 'wait',
        via: null,
        reason:
          'require-existing-device is set and the account is not present from another device; refusing lone join',
      };
    }
    if (input.controls.existingDeviceJoinAvailable) {
      return {
        action: 'join',
        via: 'existing-device',
        reason: 'existing-device join is available',
      };
    }
    if (input.controls.loneJoinAvailable) {
      return {
        action: 'join',
        via: 'lone',
        reason: 'lone join is available and require-existing-device is not set',
      };
    }
    return {
      action: 'wait',
      via: null,
      reason: 'no join control is available',
    };
  };
}
