import { useRoomContext } from '@livekit/components-react';
import { ConnectionState, type RemoteParticipant, type Room, RoomEvent } from 'livekit-client';
import { useEffect } from 'react';
import { createRateGate } from '@/shared/lib/rateGate';
import { boardHost, useCollabStore } from '@/stores/collab';
import { decode, parseJson, publish, readText } from '@/features/room/data';
import { sendChannelsTo } from '@/features/room/hostChannel';
import { hostIdentities, isHostParticipant } from '@/features/room/participant';
import {
  type GuestMsg,
  type Stroke,
  TOPIC,
  canDraw,
  parseBoardOp,
  parseGuestMsg,
  parseHostState,
  parseSnapshot,
} from './protocol';

const store = () => useCollabStore.getState();
const HELLO_RETRIES_MS = [1_500, 4_000];
/** Characters; a full board (LIMITS.boardPoints) fits. */
const MAX_SNAPSHOT = 5_000_000;

/**
 * Keeps recording and whiteboard state in sync over LiveKit data messages.
 * The host is the authority: it announces state and answers late joiners
 * with a snapshot. Everyone applies stroke operations only from senders the
 * host's state allows.
 */
export function useCollabSync(amHost: boolean) {
  const room = useRoomContext();
  useEffect(() => {
    const gates = createGates();
    const onData = (
      payload: Uint8Array,
      from?: RemoteParticipant,
      _k?: unknown,
      topic?: string,
    ) => {
      if (from && topic) route(room, amHost, from, topic, decode(payload), gates);
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, amHost]);
  useEffect(() => (amHost ? broadcastHostState(room) : greetHosts(room)), [room, amHost]);
  useEffect(() => (amHost ? undefined : receiveSnapshots(room)), [room, amHost]);
  useEffect(() => () => store().reset(), []);
}

type Gate = (key: string) => boolean;
export interface Gates {
  board: Gate; // stroke messages per drawer
  guest: Gate; // guest → host messages per guest
  hello: Gate; // snapshot requests per guest
  helloAll: Gate; // snapshot requests from everyone
}

/** Receive-side flood limits (per sender unless noted). */
export const createGates = (): Gates => ({
  board: createRateGate(40, 1_000),
  guest: createRateGate(10, 10_000),
  hello: createRateGate(6, 60_000),
  helloAll: createRateGate(5, 1_000),
});

/** Applies one incoming data message. Exported for tests. */
export function route(
  room: Room,
  amHost: boolean,
  from: RemoteParticipant,
  topic: string,
  msg: unknown,
  gates: Gates,
) {
  const id = from.identity;
  if (topic === TOPIC.board && gates.board(id)) applyRemoteOp(from, msg);
  else if (topic === TOPIC.host && !amHost && isHostParticipant(from)) {
    const state = parseHostState(msg);
    if (state) store().setHost(state);
  } else if (topic === TOPIC.guest && amHost && gates.guest(id)) {
    const guestMsg = parseGuestMsg(msg);
    if (guestMsg?.t !== 'hello' || (gates.hello(id) && gates.helloAll('*'))) {
      onGuestMessage(room, id, guestMsg);
    }
  }
}

function applyRemoteOp(from: RemoteParticipant, msg: unknown) {
  const op = parseBoardOp(msg);
  const senderIsHost = isHostParticipant(from);
  if (!op || !canDraw(store().host, from.identity, senderIsHost)) return;
  if (op.t === 'clear' && !senderIsHost) return;
  store().apply(from.identity, op);
}

function onGuestMessage(room: Room, identity: string, msg: GuestMsg | null) {
  if (msg?.t === 'hello') sendStateTo(room, identity);
  else if (msg?.t === 'draw-request') boardHost.request(identity);
  else if (msg?.t === 'draw-cancel') boardHost.deny(identity);
}

let snapshotCache: { strokes: Stroke[]; text: string } | null = null;

/** The serialised board, rebuilt only when the strokes change. */
function snapshotText(strokes: Stroke[]): string {
  if (snapshotCache?.strokes !== strokes) {
    snapshotCache = { strokes, text: JSON.stringify({ strokes }) };
  }
  return snapshotCache.text;
}

/** Host → one late joiner: current state plus every stroke. */
function sendStateTo(room: Room, identity: string) {
  const { host, strokes } = store();
  void publish(room, TOPIC.host, { t: 'state', ...host }, { to: [identity] });
  sendChannelsTo(room, identity);
  if (strokes.length === 0) return;
  room.localParticipant
    .sendText(snapshotText(strokes), {
      topic: TOPIC.snapshot,
      destinationIdentities: [identity],
    })
    .catch(() => undefined);
}

/**
 * Host: announce every state change to everyone. A guest who was just made
 * host already holds the mirrored board, so it announces that at once.
 */
function broadcastHostState(room: Room) {
  const { host } = store();
  if (host.board !== 'off' || host.recording) {
    // Recording ran in the previous host's browser; it is not ours to show.
    store().setHost({ recording: false });
    void publish(room, TOPIC.host, { t: 'state', ...store().host });
  }
  return useCollabStore.subscribe((s, prev) => {
    if (s.host !== prev.host) void publish(room, TOPIC.host, { t: 'state', ...s.host });
  });
}

/** Guest: ask the host for state on connect and whenever a host (re)joins. */
function greetHosts(room: Room) {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const send = () => {
    const to = hostIdentities(room);
    if (to.length > 0) void publish(room, TOPIC.guest, { t: 'hello' }, { to });
  };
  // A hello that reaches the host before it has registered us is dropped
  // (unknown sender), so ask again shortly after. Replies are idempotent.
  const hello = () => {
    send();
    for (const ms of HELLO_RETRIES_MS) timers.push(setTimeout(send, ms));
  };
  const onJoin = (p: RemoteParticipant) => isHostParticipant(p) && hello();
  // The host's browser holds the board. When it leaves, drop our copy, so a
  // host that reloads and its guests cannot end up with different boards.
  const onLeave = (p: RemoteParticipant) => isHostParticipant(p) && store().reset();
  room.on(RoomEvent.Connected, hello);
  room.on(RoomEvent.ParticipantConnected, onJoin);
  room.on(RoomEvent.ParticipantDisconnected, onLeave);
  if (room.state === ConnectionState.Connected) hello();
  return () => {
    timers.forEach(clearTimeout);
    room.off(RoomEvent.Connected, hello);
    room.off(RoomEvent.ParticipantConnected, onJoin);
    room.off(RoomEvent.ParticipantDisconnected, onLeave);
  };
}

/** Guest: accept whiteboard snapshots, from the host only. */
function receiveSnapshots(room: Room) {
  room.registerTextStreamHandler(TOPIC.snapshot, (reader, { identity }) => {
    const fromHost = isHostParticipant(room.remoteParticipants.get(identity));
    void readText(reader, fromHost ? MAX_SNAPSHOT : 0).then((text) => {
      const strokes = text ? parseSnapshot(parseJson(text)) : null;
      if (strokes) store().mergeSnapshot(strokes);
    });
  });
  return () => room.unregisterTextStreamHandler(TOPIC.snapshot);
}
