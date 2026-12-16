import { useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { type RemoteParticipant, type Room, RoomEvent } from 'livekit-client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRateGate } from '@/shared/lib/rateGate';
import { decode, publish } from '@/features/room/data';
import { breakoutChannel, groupOf } from '@/features/breakouts/breakouts';
import {
  CAPTION_TOPIC,
  type CaptionMsg,
  MAX_CAPTION,
  captionsChannel,
  parseCaption,
  useCaptionLines,
  useCaptionPrefs,
} from './captions';
import {
  Recognizer,
  type Segment,
  type SpeechSupport,
  installLocal,
  speechSupport,
} from './speech';

const lines = () => useCaptionLines.getState();
const INTERIM_MS = 250;

/** Shows captions from people in my group (or my whole meeting). */
export function useCaptionReceiver() {
  const room = useRoomContext();
  const gate = useMemo(() => createRateGate(15, 1_000), []);
  useEffect(() => {
    const onData = (payload: Uint8Array, from?: RemoteParticipant, _k?: unknown, t?: string) => {
      if (t !== CAPTION_TOPIC || !from || !gate(from.identity)) return;
      if (!sameGroup(room, from.identity)) return;
      const msg = parseCaption(decode(payload));
      if (msg)
        lines().put({
          ...msg,
          identity: from.identity,
          name: from.name || 'Guest',
          at: Date.now(),
        });
    };
    room.on(RoomEvent.DataReceived, onData);
    const id = setInterval(() => lines().prune(Date.now()), 1_000);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      clearInterval(id);
      lines().clear();
    };
  }, [room, gate]);
}

function sameGroup(room: Room, identity: string) {
  const b = breakoutChannel.get();
  return groupOf(b, identity) === groupOf(b, room.localParticipant.identity);
}

/** Who should get my captions: my breakout group, or everyone. */
function recipients(room: Room): string[] | undefined {
  const b = breakoutChannel.get();
  if (!b.open) return undefined;
  return [...room.remoteParticipants.values()]
    .filter((p) => sameGroup(room, p.identity))
    .map((p) => p.identity);
}

export type SenderStatus =
  'off' | 'checking' | 'running-online' | 'downloading' | SpeechSupport | 'blocked' | 'unreachable';

/**
 * While the host has captions on and my microphone is on, transcribes my
 * own speech and sends the text to the others. On-device recognition is
 * used when the browser has it; the online service only after I agree.
 */
export function useCaptionSender() {
  const room = useRoomContext();
  const on = captionsChannel.use((s) => s.state.on);
  const mic = useLocalParticipant().isMicrophoneEnabled;
  const { speak, onlineOk } = useCaptionPrefs();
  const [support, setSupport] = useState<{ lang: string; s: SpeechSupport } | null>(null);
  // Failures belong to one language: picking another starts fresh.
  const [failure, setFailure] = useState<{ lang: string; reason: string } | null>(null);
  const [install, setInstall] = useState<{ lang: string; s: 'busy' | 'failed' } | null>(null);
  const [installed, setInstalled] = useState(0);
  const blocked = failure?.lang === speak ? failure.reason : null;
  const want = on && mic && !blocked;

  useEffect(() => {
    if (!want) return;
    let live = true;
    void speechSupport(speak).then((s) => live && setSupport({ lang: speak, s }));
    return () => {
      live = false;
    };
  }, [want, speak, installed]);

  const found = support?.lang === speak ? support.s : null;
  const installing = install?.lang === speak ? install.s : null;
  const downloadFailed = found === 'download' && installing === 'failed';
  // No model to be had: the online service is what's left.
  const mode = downloadFailed ? 'online' : found;
  const local = mode === 'local';
  const run = want && (local || (mode === 'online' && onlineOk));
  useEffect(() => {
    if (!run) return;
    const send = createSender(room, speak);
    const r = new Recognizer(speak, local, send, (reason) => setFailure({ lang: speak, reason }));
    r.start();
    return () => r.stop();
  }, [run, room, speak, local]);

  const status = ((): SenderStatus => {
    if (blocked) return blocked === 'network' ? 'unreachable' : 'blocked';
    if (!want) return 'off';
    if (run && !local) return 'running-online';
    if (mode === 'download' && installing === 'busy') return 'downloading';
    return mode ?? 'checking';
  })();
  const download = useCallback(async () => {
    setInstall({ lang: speak, s: 'busy' });
    const ok = await installLocal(speak);
    // Another language's download may have taken over meanwhile.
    setInstall((i) => (i?.lang !== speak ? i : ok ? null : { lang: speak, s: 'failed' }));
    if (ok) setInstalled((n) => n + 1);
  }, [speak]);
  const retry = useCallback(() => setFailure(null), []);
  return { status, downloadFailed, download, retry };
}

/** Publishes my segments: interim ones lossy and throttled, finals reliably. */
function createSender(room: Room, lang: string) {
  let lastInterim = 0;
  return (s: Segment) => {
    const text = s.text.slice(0, MAX_CAPTION);
    if (!text) return;
    const now = Date.now();
    if (!s.final && now - lastInterim < INTERIM_MS) return;
    if (!s.final) lastInterim = now;
    const msg: CaptionMsg = { id: s.id, text, final: s.final, lang };
    const me = room.localParticipant;
    lines().put({ ...msg, identity: me.identity, name: 'You', at: now });
    const to = recipients(room);
    // An empty list would mean "everyone" to LiveKit: alone in a room, send nothing.
    if (to?.length === 0) return;
    void publish(room, CAPTION_TOPIC, msg, { to, lossy: !s.final });
  };
}
