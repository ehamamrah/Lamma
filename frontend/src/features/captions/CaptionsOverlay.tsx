import { latest, useCaptionLines, useCaptionPrefs } from './captions';

/** The newest caption lines, over the bottom of the stage. */
export function CaptionsOverlay() {
  const all = useCaptionLines((s) => s.lines);
  const show = useCaptionPrefs((s) => s.show);
  const shown = latest(all, 3);
  if (!show || shown.length === 0) return null;
  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center gap-1 px-3"
      aria-live="polite"
      aria-label="Live captions"
    >
      {shown.map((l) => (
        <p
          key={l.identity}
          className="max-w-3xl rounded-lg bg-black/75 px-3 py-1.5 text-center text-base text-white md:text-lg"
          lang={l.translated ? undefined : l.lang}
        >
          <span className="font-semibold text-amber-300">{l.name}: </span>
          <bdi>{l.translated ?? l.text}</bdi>
          {!l.final && <span className="opacity-60"> …</span>}
        </p>
      ))}
    </div>
  );
}
