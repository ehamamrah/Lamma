import { Captions } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/shared/ui/button';
import { Switch } from '@/shared/ui/switch';
import { LANGUAGES, captionsChannel, useCaptionPrefs } from './captions';
import { prepareTranslators } from './translate';
import type { useCaptionSender } from './useCaptions';

interface Props {
  isHost: boolean;
  sender: ReturnType<typeof useCaptionSender>;
  translation: { supported: boolean; error: string | null };
}

const selectClass =
  'h-8 w-full rounded-md border border-border bg-background px-2 text-sm disabled:cursor-not-allowed disabled:opacity-50';

/** CC button: the host turns captions on; everyone picks language and view. */
export function CaptionsMenu({ isHost, sender, translation }: Props) {
  const on = captionsChannel.use((s) => s.state.on);
  const prefs = useCaptionPrefs();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);
  if (!on && !isHost) return null;

  return (
    <div ref={ref} className="md:relative">
      <Button
        variant={on && prefs.show ? 'default' : 'secondary'}
        size="icon"
        aria-label="Captions"
        aria-expanded={open}
        title="Captions"
        onClick={() => setOpen(!open)}
      >
        <Captions />
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="Captions"
          className="absolute inset-x-2 bottom-full z-30 mb-2 flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-sm shadow-lg md:inset-x-auto md:left-1/2 md:w-80 md:-translate-x-1/2"
        >
          {isHost && (
            <Toggle
              id="cc-all"
              label="Captions for everyone"
              checked={on}
              onChange={(v) => captionsChannel.set({ on: v })}
            />
          )}
          {on && <Settings sender={sender} translation={translation} />}
        </div>
      )}
    </div>
  );
}

/** View, my language and translation (once captions are on). */
function Settings({ sender, translation }: Omit<Props, 'isHost'>) {
  const prefs = useCaptionPrefs();
  return (
    <>
      <Toggle
        id="cc-show"
        label="Show captions"
        checked={prefs.show}
        onChange={(show) => prefs.set({ show })}
      />
      <label className="flex flex-col gap-1">
        I speak
        <select
          className={selectClass}
          value={prefs.speak}
          onChange={(e) => prefs.set({ speak: e.target.value })}
        >
          {withCurrent(prefs.speak).map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Translate captions to
        <select
          className={selectClass}
          disabled={!translation.supported}
          value={translation.supported ? prefs.translateTo : ''}
          onChange={(e) => {
            prepareTranslators(e.target.value); // needs this click for downloads
            prefs.set({ translateTo: e.target.value });
          }}
        >
          <option value="">Don&apos;t translate</option>
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
        {!translation.supported && (
          <span className="text-xs text-muted-foreground">
            This browser can&apos;t translate on your device. Chrome on a computer can.
          </span>
        )}
        {translation.error && <span className="text-xs text-destructive">{translation.error}</span>}
      </label>
      <SenderStatus {...sender} />
    </>
  );
}

function Toggle(props: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <label htmlFor={props.id} className="flex-1 font-medium">
        {props.label}
      </label>
      <Switch id={props.id} checked={props.checked} onCheckedChange={props.onChange} />
    </div>
  );
}

const withCurrent = (code: string) =>
  LANGUAGES.some((l) => l.code === code) ? LANGUAGES : [{ code, label: code }, ...LANGUAGES];

/** What happens with my own speech, and the choices it needs from me. */
function SenderStatus({ status, downloadFailed, download, retry }: Props['sender']) {
  const allowOnline = () => useCaptionPrefs.getState().set({ onlineOk: true });
  const note = (text: string) => <p className="text-xs text-muted-foreground">{text}</p>;
  switch (status) {
    case 'local':
      return note('Your speech is captioned for the others, on this device.');
    case 'running-online':
      return note("Your speech is captioned for the others by your browser's online service.");
    case 'off':
      return note('Turn on your microphone to caption your speech.');
    case 'checking':
      return note('Checking speech recognition…');
    case 'none':
      return note("This browser can't caption your speech. You still see the others' captions.");
    case 'blocked':
      return (
        <div className="flex flex-col gap-2">
          {note('Speech recognition was refused for this page or language.')}
          <Button size="sm" variant="secondary" onClick={retry}>
            Try again
          </Button>
        </div>
      );
    case 'download':
      return (
        <div className="flex flex-col gap-2">
          {note('Download the speech model once to caption your speech on this device.')}
          <Button size="sm" onClick={() => void download()}>
            Download speech model
          </Button>
        </div>
      );
    case 'downloading':
      return (
        <div className="flex flex-col gap-2" role="status">
          {note('Downloading the speech model. This can take a few minutes.')}
          <Button size="sm" disabled>
            Downloading…
          </Button>
        </div>
      );
    case 'unreachable':
      return (
        <div className="flex flex-col gap-2">
          {note(
            "Your browser's speech service can't be reached, so your speech isn't captioned. Some browsers, such as Brave, don't include one: try Chrome. You still see the others' captions.",
          )}
          <Button size="sm" variant="secondary" onClick={retry}>
            Try again
          </Button>
        </div>
      );
    case 'online':
      return (
        <div className="flex flex-col gap-2">
          {downloadFailed && (
            <p className="text-xs text-destructive" role="alert">
              This browser didn&apos;t download the speech model.
            </p>
          )}
          {note(
            "Captioning this language needs your browser's online speech service: your voice would be sent to the browser maker. It's off unless you allow it.",
          )}
          <Button size="sm" variant="secondary" onClick={allowOnline}>
            Allow for this meeting
          </Button>
          {downloadFailed && (
            <Button size="sm" variant="ghost" onClick={() => void download()}>
              Try the download again
            </Button>
          )}
        </div>
      );
  }
}
