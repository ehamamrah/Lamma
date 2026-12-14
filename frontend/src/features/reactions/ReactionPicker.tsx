import { SmilePlus, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/shared/ui/button';
import { EMOJIS, type Emoji, SOUNDS, type Sound } from './reactions';
import { useSoundPref } from './sounds';

interface Props {
  onReact: (e: Emoji) => void;
  onSound: (s: Sound) => void;
}

const itemClass =
  'rounded-full p-1.5 text-2xl transition-transform hover:scale-125 hover:bg-muted active:scale-110';

/** Control-bar button that opens a row of emojis and a soundboard. */
export function ReactionPicker({ onReact, onSound }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const sounds = useSoundPref();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  return (
    <div ref={ref} className="md:relative">
      <Button
        variant={open ? 'default' : 'secondary'}
        size="icon"
        aria-label="Reactions"
        aria-expanded={open}
        title="Reactions"
        onClick={() => setOpen(!open)}
      >
        <SmilePlus />
      </Button>
      {open && (
        <div className="absolute inset-x-2 bottom-full z-30 mb-2 flex flex-col items-center gap-1 rounded-2xl border border-border bg-card p-1 shadow-lg md:inset-x-auto md:left-1/2 md:-translate-x-1/2">
          <div role="menu" aria-label="Send a reaction" className="flex justify-center gap-1">
            {EMOJIS.map((e) => (
              <button
                key={e}
                type="button"
                role="menuitem"
                aria-label={`React ${e}`}
                className={itemClass}
                onClick={() => onReact(e)}
              >
                {e}
              </button>
            ))}
          </div>
          <div role="menu" aria-label="Play a sound" className="flex justify-center gap-1">
            {(Object.keys(SOUNDS) as Sound[]).map((s) => (
              <button
                key={s}
                type="button"
                role="menuitem"
                aria-label={`Play ${SOUNDS[s].label}`}
                title={SOUNDS[s].label}
                className={itemClass}
                onClick={() => onSound(s)}
              >
                {SOUNDS[s].emoji}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={!sounds.on}
              aria-label={sounds.on ? 'Mute sounds from others' : 'Play sounds from others'}
              title={sounds.on ? 'Sounds on' : 'Sounds off'}
              className="rounded-full p-2 text-muted-foreground hover:bg-muted [&_svg]:size-5"
              onClick={sounds.toggle}
            >
              {sounds.on ? <Volume2 /> : <VolumeX />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
