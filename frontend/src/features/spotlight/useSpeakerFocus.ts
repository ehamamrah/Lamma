import { useRoomContext } from '@livekit/components-react';
import { RoomEvent } from 'livekit-client';
import { useEffect, useState } from 'react';
import { nextFocus } from './spotlight';

const HOLD_MS = 1_200;

/**
 * The remote participant speaker view should show, held briefly. While it is
 * off, speaker changes cost nothing and never re-render the stage.
 */
export function useSpeakerFocus(enabled: boolean): string | null {
  const room = useRoomContext();
  const [focus, setFocus] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let state = { id: null as string | null, since: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      const loudest = room.activeSpeakers.find((p) => !p.isLocal)?.identity ?? null;
      state = nextFocus(state, loudest, Date.now(), HOLD_MS);
      setFocus(state.id);
      // Held back: look again once the hold is over, if they still speak.
      if (loudest && loudest !== state.id) {
        timer = setTimeout(update, Math.max(50, state.since + HOLD_MS - Date.now()));
      }
    };
    update();
    room.on(RoomEvent.ActiveSpeakersChanged, update);
    return () => {
      clearTimeout(timer);
      room.off(RoomEvent.ActiveSpeakersChanged, update);
    };
  }, [room, enabled]);
  return enabled ? focus : null;
}
