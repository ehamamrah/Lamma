import { useEffect, useState } from 'react';
import { baseLang, useCaptionLines, useCaptionPrefs } from './captions';

/** The browser's on-device Translator API (typed here; support varies). */
interface Translator {
  translate(text: string): Promise<string>;
  destroy?: () => void;
}
interface TranslatorCtor {
  create(o: { sourceLanguage: string; targetLanguage: string }): Promise<Translator>;
}

const api = () => (globalThis as unknown as { Translator?: TranslatorCtor }).Translator;

export const translationSupported = () => typeof api()?.create === 'function';

const cache = new Map<string, Promise<Translator>>();

/**
 * A translator for one language pair, created once. Creating one may start
 * a model download, which browsers allow only right after a click, so the
 * language picker calls this while handling the click; a failed attempt is
 * forgotten so the next click can retry.
 */
export function translatorFor(from: string, to: string): Promise<Translator> {
  const key = `${from}>${to}`;
  let t = cache.get(key);
  if (!t) {
    const ctor = api();
    t = ctor
      ? ctor.create({ sourceLanguage: from, targetLanguage: to })
      : Promise.reject(new Error('unsupported'));
    t.catch(() => cache.delete(key));
    cache.set(key, t);
  }
  return t;
}

/** Frees every loaded language model except those translating into `to`. */
export function releaseTranslators(to = '') {
  for (const [key, t] of cache) {
    if (to && key.endsWith(`>${baseLang(to)}`)) continue;
    cache.delete(key);
    t.then((x) => x.destroy?.()).catch(() => undefined);
  }
}

/** Called from the picker's click: prepare every language currently heard. */
export function prepareTranslators(to: string) {
  if (!to || !translationSupported()) return;
  const heard = new Set(
    Object.values(useCaptionLines.getState().lines).map((l) => baseLang(l.lang)),
  );
  for (const from of heard) {
    if (from !== baseLang(to)) translatorFor(from, baseLang(to)).catch(() => undefined);
  }
}

/**
 * Translates final caption lines into my chosen language, on this device.
 * Lines already in that language are shown as they are.
 */
export function useCaptionTranslation() {
  const to = useCaptionPrefs((s) => s.translateTo);
  const [error, setError] = useState<{ to: string; text: string } | null>(null);
  const supported = translationSupported();

  useEffect(() => {
    if (!to || !supported) return;
    const target = baseLang(to);
    releaseTranslators(to);
    // The last line translated per speaker (ids only grow).
    const done = new Map<string, number>();
    const run = () => {
      for (const l of Object.values(useCaptionLines.getState().lines)) {
        const from = baseLang(l.lang);
        if (!l.final || l.translated || from === target || done.get(l.identity) === l.id) continue;
        done.set(l.identity, l.id);
        translatorFor(from, target)
          .then((t) => t.translate(l.text))
          .then(
            (text) => useCaptionLines.getState().translate(l.identity, l.id, text),
            () =>
              setError({
                to,
                text: `Can't translate from "${from}" yet. Pick the language again to download it.`,
              }),
          );
      }
    };
    run();
    return useCaptionLines.subscribe(run);
  }, [to, supported]);
  // Turned off, or left the meeting: the models can go.
  useEffect(() => {
    if (!to) releaseTranslators();
  }, [to]);
  useEffect(() => () => releaseTranslators(), []);

  return { supported, error: error?.to === to ? error.text : null };
}
