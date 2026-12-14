import { useRoomContext } from '@livekit/components-react';
import { type RemoteParticipant, RoomEvent } from 'livekit-client';
import { useCallback, useEffect, useMemo } from 'react';
import { createRateGate } from '@/shared/lib/rateGate';
import { sendToHost, useGuestRequests } from '@/features/room/hostChannel';
import { HAND_TOPIC, handsChannel, handsHost, parseHandMsg } from './hands';

/**
 * Host side of the raise-hand queue: applies guests' requests (the sender
 * comes from LiveKit, so nobody can raise or lower someone else's hand) and
 * drops hands of people who leave.
 */
export function useHandsHost(amHost: boolean) {
  const room = useRoomContext();
  const gate = useMemo(() => createRateGate(6, 10_000), []);
  const handle = useCallback((identity: string, msg: unknown) => {
    const m = parseHandMsg(msg);
    if (m?.t === 'raise') handsHost.raise(identity);
    else if (m?.t === 'lower') handsHost.lower(identity);
  }, []);
  useGuestRequests(amHost, HAND_TOPIC, gate, handle);
  useEffect(() => {
    if (!amHost) return;
    const onLeave = (p: RemoteParticipant) => handsHost.lower(p.identity);
    room.on(RoomEvent.ParticipantDisconnected, onLeave);
    return () => {
      room.off(RoomEvent.ParticipantDisconnected, onLeave);
    };
  }, [room, amHost]);
}

/** My hand: whether it is up, my place in the queue, and a toggle. */
export function useMyHand(amHost: boolean) {
  const room = useRoomContext();
  const me = room.localParticipant.identity;
  const place = handsChannel.use((s) => s.state.queue.indexOf(me));
  const up = place >= 0;
  const toggle = useCallback(() => {
    if (amHost) return up ? handsHost.lower(me) : handsHost.raise(me);
    sendToHost(room, HAND_TOPIC, { t: up ? 'lower' : 'raise' });
  }, [room, amHost, me, up]);
  return { up, place: place + 1, toggle };
}
