import {
  CarouselLayout,
  FocusLayout,
  GridLayout,
  ParticipantTile,
  type TrackReferenceOrPlaceholder,
  useTracks,
} from '@livekit/components-react';
import { RoomEvent, Track } from 'livekit-client';
import { type ReactNode, memo } from 'react';
import { useIsMobile } from '@/shared/lib/useMediaQuery';
import { useCollabStore } from '@/stores/collab';
import { Whiteboard } from '@/features/whiteboard/Whiteboard';
import { spotlightChannel, useLayoutPref } from '@/features/spotlight/spotlight';
import { useSpeakerFocus } from '@/features/spotlight/useSpeakerFocus';
import { WatchStage } from '@/features/watch/WatchStage';
import { useSameGroup } from '@/features/breakouts/useBreakouts';
import { watchChannel } from '@/features/watch/watch';

// Besides joins, leaves and tracks: what the grid's order depends on. The
// default adds every connection-quality and stream-state change of everyone.
const STAGE_EVENTS = [
  RoomEvent.ActiveSpeakersChanged,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
];

/**
 * Grid of cameras. The whiteboard, a shared video, a screen share, the host's spotlight or
 * (in speaker view) the active speaker takes focus, in that order, with the
 * other cameras in a strip: beside it on desktop, below it on phones.
 * Memoised: opening a panel must not re-render every video tile.
 */
export const Stage = memo(function Stage({ isHost }: { isHost: boolean }) {
  const sameGroup = useSameGroup();
  const all = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false, updateOnlyOn: STAGE_EVENTS },
  );
  // In breakout rooms, only my group is on stage.
  const tracks = all.filter((t) => sameGroup(t.participant.identity));
  const board = useCollabStore((s) => s.host.board !== 'off');
  const watching = watchChannel.use((s) => s.state.watch !== null);
  const screen = tracks.find((t) => t.source === Track.Source.ScreenShare);
  const spotlight = spotlightChannel.use((s) => s.state.id);
  const speakerView = useLayoutPref((s) => s.layout === 'speaker');
  const speaker = useSpeakerFocus(speakerView && !spotlight);
  const cameraOf = (id: string | null) =>
    id
      ? tracks.find((t) => t.source === Track.Source.Camera && t.participant.identity === id)
      : undefined;
  const focus = screen ?? cameraOf(spotlight) ?? cameraOf(speaker);

  if (board)
    return (
      <Focused strip={tracks}>
        <Whiteboard />
      </Focused>
    );
  if (watching)
    return (
      <Focused strip={tracks}>
        <WatchStage isHost={isHost} />
      </Focused>
    );
  if (focus) {
    return (
      <Focused strip={tracks.filter((t) => t !== focus)}>
        <FocusLayout trackRef={focus} className="h-full" />
      </Focused>
    );
  }
  return (
    <GridLayout tracks={tracks} className="h-full">
      <ParticipantTile />
    </GridLayout>
  );
});

function Focused({
  strip,
  children,
}: {
  strip: TrackReferenceOrPlaceholder[];
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  return (
    <div className="flex h-full gap-2 overflow-hidden max-md:flex-col">
      <div className="min-h-0 min-w-0 flex-1">{children}</div>
      {strip.length > 0 && (
        // Fixed-size, clipped box: the carousel sizes its tiles from it.
        <div className="shrink-0 overflow-hidden max-md:h-28 md:w-52">
          <CarouselLayout
            tracks={strip}
            orientation={isMobile ? 'horizontal' : 'vertical'}
            className="lk-carousel size-full"
          >
            <ParticipantTile />
          </CarouselLayout>
        </div>
      )}
    </div>
  );
}
