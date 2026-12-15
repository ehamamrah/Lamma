import { useRoomContext } from '@livekit/components-react';
import { type RemoteParticipant, type Room, RoomEvent } from 'livekit-client';
import { useEffect } from 'react';
import { type StoreApi, type UseBoundStore, create } from 'zustand';
import { coalesce } from '@/shared/lib/coalesce';
import { decode, parseJson, publish, readText } from './data';
import { isHostParticipant } from './participant';

/**
 * A piece of meeting state owned by the host's browser and mirrored to every
 * guest, like the whiteboard permissions: the host announces each change and
 * answers late joiners (through the collab hello); guests accept it only from
 * a participant whose server-set role is host, and drop it when the host
 * leaves.
 */
export interface HostChannel<S> {
  topic: string;
  initial: S;
  parse: (v: unknown) => S | null;
  use: UseBoundStore<StoreApi<{ state: S }>>;
  get: () => S;
  /** Host only: change the state (it is broadcast by useHostChannels). */
  set: (next: S) => void;
  reset: () => void;
}

// Reliable data packets are size-limited; bigger states go as a text stream.
const PACKET_LIMIT = 12_000;
const MAX_STATE = 200_000;
/** Bursts (everyone voting at once) become one broadcast per interval. */
export const BROADCAST_MS = 200;

const channels: HostChannel<unknown>[] = [];

export function createHostChannel<S>(
  topic: string,
  initial: S,
  parse: (v: unknown) => S | null,
): HostChannel<S> {
  const use = create<{ state: S }>()(() => ({ state: initial }));
  const channel: HostChannel<S> = {
    topic,
    initial,
    parse,
    use,
    get: () => use.getState().state,
    set: (state) => use.setState({ state }),
    reset: () => use.setState({ state: initial }),
  };
  channels.push(channel as HostChannel<unknown>);
  return channel;
}

/** Sends one channel's state, to `to` or to everyone. Best effort. */
function send(room: Room, c: HostChannel<unknown>, to?: string[]) {
  const msg = { s: c.get() };
  const text = JSON.stringify(msg);
  if (text.length <= PACKET_LIMIT) return void publish(room, c.topic, msg, { to });
  room.localParticipant
    .sendText(text, { topic: c.topic, destinationIdentities: to })
    .catch(() => undefined);
}

/** Host: answers a late joiner's hello with every channel's state. */
export function sendChannelsTo(room: Room, identity: string) {
  for (const c of channels) send(room, c, [identity]);
}

/** Guest: applies a state message on `topic` if it came from the host. */
export function acceptHostState(topic: string, from: RemoteParticipant | undefined, msg: unknown) {
  const c = channels.find((x) => x.topic === topic);
  if (!c || !isHostParticipant(from) || typeof msg !== 'object' || msg === null) return;
  const state = c.parse((msg as { s?: unknown }).s);
  if (state !== null) c.set(state);
}

export const resetChannels = () => channels.forEach((c) => c.reset());

/** Keeps every host channel in sync. Mounted once per room. */
export function useHostChannels(amHost: boolean) {
  const room = useRoomContext();
  useEffect(() => (amHost ? broadcastChanges(room) : receiveStates(room)), [room, amHost]);
  useEffect(() => () => resetChannels(), []);
}

function broadcastChanges(room: Room) {
  // A guest promoted to host already holds the mirrored state: announce it.
  for (const c of channels) if (c.get() !== c.initial) send(room, c);
  const subs = channels.map((c) => {
    const broadcast = coalesce(() => send(room, c), BROADCAST_MS);
    const off = c.use.subscribe((s, prev) => {
      if (s.state !== prev.state) broadcast.call();
    });
    return () => {
      off();
      broadcast.cancel();
    };
  });
  return () => subs.forEach((off) => off());
}

function receiveStates(room: Room) {
  const onData = (payload: Uint8Array, from?: RemoteParticipant, _k?: unknown, t?: string) => {
    if (t && channels.some((c) => c.topic === t)) acceptHostState(t, from, decode(payload));
  };
  const onLeave = (p: RemoteParticipant) => isHostParticipant(p) && resetChannels();
  room.on(RoomEvent.DataReceived, onData);
  room.on(RoomEvent.ParticipantDisconnected, onLeave);
  for (const c of channels) {
    room.registerTextStreamHandler(c.topic, (reader, { identity }) => {
      const from = room.remoteParticipants.get(identity);
      void readText(reader, isHostParticipant(from) ? MAX_STATE : 0).then(
        (text) => text && acceptHostState(c.topic, from, parseJson(text)),
      );
    });
  }
  return () => {
    room.off(RoomEvent.DataReceived, onData);
    room.off(RoomEvent.ParticipantDisconnected, onLeave);
    for (const c of channels) room.unregisterTextStreamHandler(c.topic);
  };
}

/**
 * Host: handles guest → host requests on `topic` (votes, raised hands),
 * dropping floods per sender.
 */
export function useGuestRequests(
  amHost: boolean,
  topic: string,
  gate: (key: string) => boolean,
  handle: (identity: string, msg: unknown) => void,
) {
  const room = useRoomContext();
  useEffect(() => {
    if (!amHost) return;
    const onData = (payload: Uint8Array, from?: RemoteParticipant, _k?: unknown, t?: string) => {
      if (t === topic && from && gate(from.identity)) handle(from.identity, decode(payload));
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, amHost, topic, gate, handle]);
}

/** Guest: sends a request to the host(s) in the room. False when none is. */
export function sendToHost(room: Room, topic: string, msg: unknown): boolean {
  const to = [...room.remoteParticipants.values()].filter(isHostParticipant).map((p) => p.identity);
  if (to.length > 0) void publish(room, topic, msg, { to });
  return to.length > 0;
}

/** Validation helpers shared by the channel parsers. */
export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 64;
export const isIdList = (v: unknown, max = 300): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every(isId);
export const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max;
