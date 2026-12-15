import { useRoomContext } from '@livekit/components-react';
import { type Room, RoomEvent } from 'livekit-client';
import { useCallback, useEffect, useState } from 'react';
import { type Breakouts, breakoutChannel, breakoutHost, groupOf } from './breakouts';

/**
 * Keeps my media inside my breakout group, enforced by LiveKit: my tracks
 * may only be subscribed by people in my group (the SFU refuses everyone
 * else), and I unsubscribe from everyone outside it. With the rooms closed,
 * everything is open again.
 */
export function useBreakoutIsolation() {
  const room = useRoomContext();
  useEffect(() => {
    let lastKey = '';
    const apply = () => {
      lastKey = isolate(room, breakoutChannel.get(), lastKey);
    };
    apply();
    const off = breakoutChannel.use.subscribe(apply);
    const events = [
      RoomEvent.ParticipantConnected,
      RoomEvent.TrackPublished,
      RoomEvent.Connected,
    ] as const;
    for (const e of events) room.on(e, apply);
    return () => {
      off();
      for (const e of events) room.off(e, apply);
    };
  }, [room]);
}

/** Applies one breakout state; returns the permission key it set. */
function isolate(room: Room, b: Breakouts, lastKey: string): string {
  const me = room.localParticipant.identity;
  const mine = groupOf(b, me);
  const remotes = [...room.remoteParticipants.values()];
  const peers = remotes.filter((p) => groupOf(b, p.identity) === mine).map((p) => p.identity);
  const key = b.open ? peers.sort().join(',') : '*';
  if (key !== lastKey) {
    room.localParticipant.setTrackSubscriptionPermissions(
      !b.open,
      b.open ? peers.map((participantIdentity) => ({ participantIdentity, allowAll: true })) : [],
    );
  }
  for (const p of remotes) {
    const same = groupOf(b, p.identity) === mine;
    for (const pub of p.trackPublications.values()) {
      if (pub.isDesired !== same) pub.setSubscribed(same);
    }
  }
  return key;
}

/** My group (0 = main room), live. */
export function useMyGroup(): number {
  const room = useRoomContext();
  const me = room.localParticipant.identity;
  return breakoutChannel.use((s) => groupOf(s.state, me));
}

/** Whether someone is in my group right now (always true with rooms closed). */
export function useSameGroup(): (identity: string) => boolean {
  const state = breakoutChannel.use((s) => s.state);
  const mine = useMyGroup();
  return useCallback((identity: string) => groupOf(state, identity) === mine, [state, mine]);
}

/** Seconds until the rooms close, counted from when the host's notice arrived. */
export function useCountdown(): number | null {
  const state = breakoutChannel.use((s) => s.state);
  const [tick, setTick] = useState<{ from: Breakouts; left: number } | null>(null);
  useEffect(() => {
    const { closesIn } = state;
    if (closesIn === null) return;
    const start = performance.now();
    const id = setInterval(() => {
      const left = Math.max(0, Math.ceil(closesIn - (performance.now() - start) / 1000));
      setTick((t) => (t?.from === state && t.left === left ? t : { from: state, left }));
      if (left === 0) clearInterval(id);
    }, 500);
    return () => clearInterval(id);
  }, [state]);
  // Each broadcast carries the time left then, so start again from it.
  return tick?.from === state ? tick.left : state.closesIn;
}

/** Host: closes the rooms when the countdown it started runs out. */
export function useBreakoutTimer(amHost: boolean) {
  // A timer, not useCountdown: this runs in the room layout, which must not
  // re-render every second.
  const state = breakoutChannel.use((s) => s.state);
  useEffect(() => {
    if (!amHost || state.closesIn === null) return;
    const id = setTimeout(breakoutHost.close, state.closesIn * 1000);
    return () => clearTimeout(id);
  }, [amHost, state]);
}
