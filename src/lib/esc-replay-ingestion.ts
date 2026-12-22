import { isReplayEventFragment } from '@/lib/replay';
import { sanitizeReplayEvent } from '@/recorder/privacy';

export function sanitizeEscReplayUpload(events: any[], baseUrl: string) {
  return events
    .map(event => {
      if (isReplayEventFragment(event)) {
        const { id, index, total, value } = event.data;
        if (
          !/^[a-z0-9]{1,24}-[a-z0-9]{1,24}$/.test(id) ||
          total > 256 ||
          !Number.isFinite(event.timestamp) ||
          value.length > 500000
        )
          return null;
        // The recorder scrubs BEFORE splitting a large event. A fragment is only
        // partial JSON and cannot be re-scrubbed here. Accept its bounded envelope
        // only after the caller verifies the private-recorder version and origin.
        return { type: event.type, timestamp: event.timestamp, data: { id, index, total, value } };
      }
      return sanitizeReplayEvent(event, baseUrl);
    })
    .filter(Boolean);
}
