import { create } from 'zustand';
import { createHostChannel, isObj } from '@/features/room/hostChannel';

export const CAPTION_TOPIC = 'lamma.caption';
export const MAX_CAPTION = 400;
const SHOW_MS = 7_000;

/** Whether the host turned live captions on for the meeting. */
export const captionsChannel = createHostChannel<{ on: boolean }>(
  'lamma.captions',
  { on: false },
  (v) => (isObj(v) && typeof v.on === 'boolean' ? { on: v.on } : null),
);

export interface CaptionMsg {
  id: number;
  text: string;
  final: boolean;
  lang: string;
}

const LANG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,3}$/;

export function parseCaption(v: unknown): CaptionMsg | null {
  if (!isObj(v)) return null;
  const { id, text, final, lang } = v;
  if (!Number.isInteger(id) || (id as number) < 0 || typeof final !== 'boolean') return null;
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_CAPTION) return null;
  if (typeof lang !== 'string' || lang.length > 35 || !LANG.test(lang)) return null;
  return { id: id as number, text, final, lang };
}

/** The latest line from one speaker. */
export interface Line extends CaptionMsg {
  identity: string;
  name: string;
  at: number;
  translated?: string;
}

interface CaptionState {
  lines: Record<string, Line>;
  put: (line: Line) => void;
  translate: (identity: string, id: number, text: string) => void;
  prune: (now: number) => void;
  clear: () => void;
}

/** Current lines, one per speaker; stale lines fade out. */
export const useCaptionLines = create<CaptionState>()((set) => ({
  lines: {},
  put: (line) =>
    set((s) => {
      const prev = s.lines[line.identity];
      // A late interim result must not overwrite the final text it led to.
      if (prev && prev.id === line.id && prev.final && !line.final) return s;
      return { lines: { ...s.lines, [line.identity]: line } };
    }),
  translate: (identity, id, translated) =>
    set((s) => {
      const line = s.lines[identity];
      return line?.id === id ? { lines: { ...s.lines, [identity]: { ...line, translated } } } : s;
    }),
  prune: (now) =>
    set((s) => {
      const keep = Object.values(s.lines).filter((l) => now - l.at < SHOW_MS);
      return keep.length === Object.keys(s.lines).length
        ? s
        : { lines: Object.fromEntries(keep.map((l) => [l.identity, l])) };
    }),
  clear: () => set({ lines: {} }),
}));

/** The newest `n` lines, oldest first. */
export const latest = (lines: Record<string, Line>, n: number) =>
  Object.values(lines)
    .sort((a, b) => a.at - b.at)
    .slice(-n);

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    // storage blocked: keep it for this visit
  }
}

export interface CaptionPrefs {
  show: boolean;
  /** The language I speak (BCP 47). */
  speak: string;
  /** Translate others' captions into this language ('' = off). */
  translateTo: string;
  /** Allowed the browser's online speech service this visit. */
  onlineOk: boolean;
  set: (p: Partial<Omit<CaptionPrefs, 'set'>>) => void;
}

export const useCaptionPrefs = create<CaptionPrefs>()((set) => ({
  show: true,
  speak: stored('lamma.captions.speak') ?? (globalThis.navigator?.language || 'en-US'),
  translateTo: stored('lamma.captions.translate') ?? '',
  onlineOk: false,
  set: (p) => {
    if (p.speak) store('lamma.captions.speak', p.speak);
    if (p.translateTo !== undefined) store('lamma.captions.translate', p.translateTo);
    set(p);
  },
}));

/** Languages offered for speaking and translation. */
export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en-US', label: 'English' },
  { code: 'ar', label: 'العربية' },
  { code: 'es-ES', label: 'Español' },
  { code: 'fr-FR', label: 'Français' },
  { code: 'de-DE', label: 'Deutsch' },
  { code: 'it-IT', label: 'Italiano' },
  { code: 'pt-BR', label: 'Português' },
  { code: 'tr-TR', label: 'Türkçe' },
  { code: 'ru-RU', label: 'Русский' },
  { code: 'hi-IN', label: 'हिन्दी' },
  { code: 'zh-CN', label: '中文' },
  { code: 'ja-JP', label: '日本語' },
  { code: 'ko-KR', label: '한국어' },
  { code: 'ur-PK', label: 'اردو' },
  { code: 'fa-IR', label: 'فارسی' },
  { code: 'he-IL', label: 'עברית' },
  { code: 'bn-BD', label: 'বাংলা' },
  { code: 'id-ID', label: 'Bahasa Indonesia' },
  { code: 'vi-VN', label: 'Tiếng Việt' },
  { code: 'th-TH', label: 'ไทย' },
  { code: 'nl-NL', label: 'Nederlands' },
  { code: 'pl-PL', label: 'Polski' },
  { code: 'uk-UA', label: 'Українська' },
  { code: 'sv-SE', label: 'Svenska' },
  { code: 'el-GR', label: 'Ελληνικά' },
  { code: 'ro-RO', label: 'Română' },
  { code: 'cs-CZ', label: 'Čeština' },
];

/** "en-US" → "en": translators work on base languages. */
export const baseLang = (tag: string) => tag.split('-')[0]!.toLowerCase();
