import { useSpeakingParticipants } from '@livekit/components-react';
import { useEffect, useRef, useState } from 'react';
import { nextFocus } from './spotlight';

/** The remote participant speaker view should show, held briefly. */
export function useSpeakerFocus(enabled: boolean): string | null {
  const speakers = useSpeakingParticipants();
  const loudest = speakers.find((p) => !p.isLocal)?.identity ?? null;
  const [focus, setFocus] = useState<string | null>(null);
  const state = useRef({ id: null as string | null, since: 0 });

  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      state.current = nextFocus(state.current, loudest, Date.now());
      setFocus(state.current.id);
    };
    tick();
    // Re-check after the hold, in case the new speaker keeps talking.
    const id = setInterval(tick, 400);
    return () => clearInterval(id);
  }, [enabled, loudest]);
  return enabled ? focus : null;
}
