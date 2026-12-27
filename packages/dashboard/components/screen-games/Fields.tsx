/** Form fields and notes shared by the Catching, Drop and Avatars pages. */

export function Check({ name, label, on }: { name: string; label: string; on: boolean }) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        type="checkbox"
        className="checkbox-toggle"
        defaultChecked={on}
      />
    </div>
  );
}

export function Num({
  name,
  label,
  value,
  hint,
  step,
}: {
  name: string;
  label: string;
  value: number;
  hint?: string;
  step?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} type="number" min={0} step={step} defaultValue={value} />
      {hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

export function PlatformNote() {
  return (
    <div className="callout">
      <div>
        Commands work from Twitch, YouTube, TikTok and Kick chat.{' '}
        <b>TikTok cannot send chat messages</b>, so TikTok viewers see the result on screen only,
        with no reply. Points are kept per platform.
      </div>
    </div>
  );
}
