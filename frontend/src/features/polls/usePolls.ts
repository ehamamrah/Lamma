import { useRoomContext } from '@livekit/components-react';
import { useCallback, useEffect, useMemo } from 'react';
import { createRateGate } from '@/shared/lib/rateGate';
import { sendToHost, useGuestRequests } from '@/features/room/hostChannel';
import { VOTE_TOPIC, parseVote, pollHost, useMyVotes } from './polls';

/** Host: counts guests' votes. The voter is LiveKit's sender identity. */
export function usePollHost(amHost: boolean) {
  const gate = useMemo(() => createRateGate(10, 10_000), []);
  const handle = useCallback((identity: string, msg: unknown) => {
    const v = parseVote(msg);
    if (v) pollHost.vote(identity, v.id, v.option);
  }, []);
  useGuestRequests(amHost, VOTE_TOPIC, gate, handle);
  useEffect(() => {
    if (amHost) pollHost.adopt();
  }, [amHost]);
}

/** Casts my vote (the host's tally is what everyone sees). */
export function useVote(amHost: boolean) {
  const room = useRoomContext();
  return useCallback(
    (id: string, option: number) => {
      const me = room.localParticipant.identity;
      if (amHost) pollHost.vote(me, id, option);
      else if (!sendToHost(room, VOTE_TOPIC, { t: 'vote', id, option })) return;
      useMyVotes.setState((s) => ({ votes: { ...s.votes, [id]: option } }));
    },
    [room, amHost],
  );
}
