import { useRoomContext } from '@livekit/components-react';
import { type RemoteParticipant, RoomEvent } from 'livekit-client';
import { useCallback, useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { createRateGate } from '@/shared/lib/rateGate';
import { decode, publish } from '@/features/room/data';
import {
  type Emoji,
  REACTION_TOPIC,
  SOUNDS,
  type Sound,
  createComboTracker,
  parseReaction,
  parseSound,
} from './reactions';
import { playSound } from './sounds';
import { breakoutChannel, groupOf } from '@/features/breakouts/breakouts';

export interface FloatingReaction {
  id: number;
  emoji: string;
  name: string;
  left: number; // % from the left edge of the stage
}

export interface Combo {
  id: number;
  emoji: string;
  count: number;
}

const LIFETIME_MS = 3_000;
const COMBO_MS = 2_200;
const MAX_VISIBLE = 30;
let nextId = 0;

/** Only the overlay subscribes, so a reaction never re-renders the stage. */
export const useFloatingReactions = create<{ items: FloatingReaction[]; combo: Combo | null }>()(
  () => ({ items: [], combo: null }),
);

function show(emoji: string, name: string) {
  const id = nextId++;
  const item = { id, emoji, name, left: 5 + Math.random() * 80 };
  useFloatingReactions.setState((s) => ({ items: [...s.items.slice(-MAX_VISIBLE + 1), item] }));
  setTimeout(
    () => useFloatingReactions.setState((s) => ({ items: s.items.filter((r) => r.id !== id) })),
    LIFETIME_MS,
  );
}

function burst(emoji: string, count: number) {
  const id = nextId++;
  useFloatingReactions.setState({ combo: { id, emoji, count } });
  setTimeout(
    () => useFloatingReactions.setState((s) => (s.combo?.id === id ? { combo: null } : s)),
    COMBO_MS,
  );
}

/** Receive-side flood limits; sounds are stricter than emojis. */
function createGates() {
  return {
    emoji: createRateGate(5, 3_000),
    sound: createRateGate(1, 4_000),
    room: createRateGate(10, 1_000),
    roomSound: createRateGate(3, 2_000),
  };
}

/**
 * Sends and receives emoji reactions and soundboard clips (lossy data
 * messages). Floods are dropped per sender and across the whole room. When
 * several people send the same emoji together it bursts as a combo.
 */
export function useReactions() {
  const room = useRoomContext();
  const gates = useMemo(() => createGates(), []);
  const combo = useMemo(() => createComboTracker(), []);

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      from?: RemoteParticipant,
      _k?: unknown,
      topic?: string,
    ) => {
      if (topic !== REACTION_TOPIC || !from) return;
      // In breakout rooms, reactions and sounds stay within each room.
      const b = breakoutChannel.get();
      if (groupOf(b, from.identity) !== groupOf(b, room.localParticipant.identity)) return;
      const msg = decode(payload);
      const name = from.name || 'Guest';
      const emoji = parseReaction(msg);
      if (emoji && gates.emoji(from.identity) && gates.room('*')) {
        show(emoji, name);
        const n = combo(emoji, from.identity);
        if (n) burst(emoji, n);
      }
      const sound = parseSound(msg);
      if (sound && gates.sound(from.identity) && gates.roomSound('*')) {
        show(SOUNDS[sound].emoji, name);
        playSound(sound);
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      useFloatingReactions.setState({ items: [], combo: null });
    };
  }, [room, gates, combo]);

  const me = room.localParticipant.identity;
  const react = useCallback(
    (emoji: Emoji) => {
      if (!gates.emoji(me)) return;
      show(emoji, 'You');
      const n = combo(emoji, me);
      if (n) burst(emoji, n);
      void publish(room, REACTION_TOPIC, { e: emoji }, { lossy: true });
    },
    [room, gates, combo, me],
  );
  const sound = useCallback(
    (s: Sound) => {
      if (!gates.sound(me)) return;
      show(SOUNDS[s].emoji, 'You');
      playSound(s);
      void publish(room, REACTION_TOPIC, { s }, { lossy: true });
    },
    [room, gates, me],
  );
  return useMemo(() => ({ react, sound }), [react, sound]);
}
