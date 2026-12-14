import { useRoomContext } from '@livekit/components-react';
import { type Participant, RoomEvent } from 'livekit-client';
import { useEffect } from 'react';
import { useMeetingStore } from '@/stores/meeting';
import { knownRole } from './participant';

/**
 * Keeps my role in step with the server: a promotion, demotion or host
 * hand-over arrives as a change of my LiveKit metadata, which only the
 * server can set. The role here drives the UI; the API authorizes actions.
 */
export function useRoleSync() {
  const room = useRoomContext();
  useEffect(() => {
    const apply = (p: Participant) => {
      const role = knownRole(p);
      const me = useMeetingStore.getState().me;
      if (role && me && me.role !== role) useMeetingStore.getState().set({ me: { ...me, role } });
    };
    const onChange = (_old: string | undefined, p: Participant) => {
      if (p === room.localParticipant) apply(p);
    };
    room.on(RoomEvent.ParticipantMetadataChanged, onChange);
    return () => {
      room.off(RoomEvent.ParticipantMetadataChanged, onChange);
    };
  }, [room]);
}
