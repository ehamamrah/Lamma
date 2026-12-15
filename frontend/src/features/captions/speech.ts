/**
 * The browser's speech recognition (Web Speech API), preferring on-device
 * processing. Typed here because support and shape vary between browsers.
 */
interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEvent {
  resultIndex: number;
  results: { length: number; [i: number]: RecognitionResult };
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface Options {
  langs: string[];
  processLocally: boolean;
}
interface RecognitionCtor {
  new (): Recognition;
  available?: (o: Options) => Promise<string>;
  install?: (o: Options) => Promise<boolean>;
}

const ctor = (): RecognitionCtor | undefined => {
  const w = globalThis as unknown as Record<string, RecognitionCtor | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/**
 * local: runs on this device. download: can run on this device after a
 * one-time model download. online: only the browser's online service (audio
 * leaves the device, so we ask first). none: no speech recognition.
 */
export type SpeechSupport = 'local' | 'download' | 'online' | 'none';

export async function speechSupport(lang: string): Promise<SpeechSupport> {
  const C = ctor();
  if (!C) return 'none';
  if (typeof C.available !== 'function') return 'online';
  try {
    const s = await C.available({ langs: [lang], processLocally: true });
    if (s === 'available') return 'local';
    if (s === 'downloadable' || s === 'downloading') return 'download';
  } catch {
    // treated as no on-device support
  }
  return 'online';
}

/** Downloads the on-device model (needs a click). True when ready. */
export async function installLocal(lang: string): Promise<boolean> {
  try {
    return (await ctor()?.install?.({ langs: [lang], processLocally: true })) === true;
  } catch {
    return false;
  }
}

export interface Segment {
  id: number;
  text: string;
  final: boolean;
}

const HEALTHY_MS = 3_000;

/**
 * Continuous recognition of my microphone. The browser ends a session after
 * silence or a network hiccup, so it restarts until stopped; a refused
 * microphone or service stops it for good and reports why.
 */
export class Recognizer {
  private rec: Recognition | null = null;
  private running = false;
  // Starts from the clock, so ids never repeat after the mic was off: a
  // repeated id would be taken for a line already shown or translated.
  private seq = Date.now();
  private restarts = 0;
  private startedAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private lang: string,
    private local: boolean,
    private onSegment: (s: Segment) => void,
    private onFatal: (reason: string) => void,
  ) {}

  start() {
    const C = ctor();
    if (!C || this.running) return;
    this.running = true;
    this.rec = new C();
    this.rec.lang = this.lang;
    this.rec.continuous = true;
    this.rec.interimResults = true;
    if (this.local) this.rec.processLocally = true;
    this.rec.onresult = (e) => this.onResult(e);
    this.rec.onerror = (e) => this.onError(e.error);
    this.rec.onend = () => this.restart();
    this.begin();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    if (this.rec) {
      this.rec.onend = null;
      this.rec.abort();
    }
    this.rec = null;
  }

  private begin() {
    this.startedAt = Date.now();
    try {
      this.rec?.start();
    } catch {
      this.restart(); // "already started": try again shortly
    }
  }

  private restart() {
    if (!this.running) return;
    clearTimeout(this.timer);
    // A session that ran for a while just ended in silence: resume at once.
    // Only quick failures (no network) back off.
    if (Date.now() - this.startedAt > HEALTHY_MS) this.restarts = 0;
    const delay = Math.min(10_000, 250 * 2 ** Math.min(this.restarts++, 6));
    this.timer = setTimeout(() => this.begin(), delay);
  }

  private onResult(e: RecognitionEvent) {
    this.restarts = 0;
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (!r) continue;
      if (r.isFinal) this.onSegment({ id: this.seq++, text: r[0].transcript.trim(), final: true });
      else interim += r[0].transcript;
    }
    if (interim.trim()) this.onSegment({ id: this.seq, text: interim.trim(), final: false });
  }

  private onError(error: string) {
    if (
      error === 'not-allowed' ||
      error === 'service-not-allowed' ||
      error === 'language-not-supported'
    ) {
      this.stop();
      this.onFatal(error);
    }
    // no-speech, aborted, network: onend follows and we restart
  }
}
