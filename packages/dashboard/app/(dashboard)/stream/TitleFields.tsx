'use client';

import {
  DEFAULT_VERTICAL_SUFFIX,
  VERTICAL_AFFIX_MAX,
  type VerticalTitleOptions,
  verticalYoutubeTitle,
  YOUTUBE_TITLE_MAX,
  youtubeTitle,
} from '@streamtool/shared/youtube-title';
import { useState } from 'react';
import { useSaves } from '@/components/ActionForm';

/** Both YouTube titles as they would be sent. */
function Preview({ title, ...vertical }: { title: string } & VerticalTitleOptions) {
  const main = title.trim() || 'Your title';
  const lines = [
    ['Horizontal', youtubeTitle(main)],
    ['Vertical', verticalYoutubeTitle(main, vertical)],
  ];
  return (
    <div className="hint" aria-live="polite" style={{ marginBottom: 12 }}>
      {lines.map(([label, text]) => (
        <div key={label}>
          {label}: <strong style={{ whiteSpace: 'pre-wrap' }}>{text}</strong>{' '}
          <span className="mono">
            ({[...text].length}/{YOUTUBE_TITLE_MAX})
          </span>
        </div>
      ))}
    </div>
  );
}

interface TitleFieldsProps {
  /** The last title sent; shown until another one is typed. */
  initialTitle: string;
  youtube: boolean;
  prefix?: string;
  suffix?: string;
}

/** The title to push, and for YouTube an own one for the vertical stream (this push only). What is
 * typed stays until it was sent from here, also when the page reloads its data. */
export function TitleFields(props: TitleFieldsProps) {
  return <Fields key={useSaves()} {...props} />;
}

function Fields(props: TitleFieldsProps) {
  const [typed, setTitle] = useState<string | null>(null);
  const title = typed ?? props.initialTitle;
  const [own, setOwn] = useState('');
  return (
    <>
      <div className="field">
        <label htmlFor="title">Stream title</label>
        <input
          id="title"
          name="title"
          required
          maxLength={140}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Playing something fun"
        />
        <div className="hint">YouTube keeps the first 100 characters.</div>
      </div>
      {props.youtube ? (
        <>
          <div className="field">
            <label htmlFor="verticalTitle">Title for the vertical stream (optional)</label>
            <input
              id="verticalTitle"
              name="verticalTitle"
              maxLength={YOUTUBE_TITLE_MAX}
              value={own}
              onChange={(e) => setOwn(e.target.value)}
            />
            <div className="hint">
              Used exactly as typed, for this time only. Empty: your title with the saved prefix and
              suffix.
            </div>
          </div>
          <Preview title={title} own={own} prefix={props.prefix} suffix={props.suffix} />
        </>
      ) : null}
    </>
  );
}

/** The saved prefix and suffix of the vertical title, previewed on the last title sent. */
export function AffixFields(props: { title: string; prefix?: string; suffix?: string }) {
  const [prefix, setPrefix] = useState(props.prefix ?? '');
  const [suffix, setSuffix] = useState(props.suffix ?? DEFAULT_VERTICAL_SUFFIX);
  return (
    <>
      <div className="field">
        <label htmlFor="verticalPrefix">Vertical title prefix</label>
        <input
          id="verticalPrefix"
          name="verticalPrefix"
          maxLength={VERTICAL_AFFIX_MAX}
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="verticalSuffix">Vertical title suffix</label>
        <input
          id="verticalSuffix"
          name="verticalSuffix"
          maxLength={VERTICAL_AFFIX_MAX}
          value={suffix}
          onChange={(e) => setSuffix(e.target.value)}
        />
        <div className="hint">
          Used when there is no own vertical title. A long title is shortened, never these.
        </div>
      </div>
      <Preview title={props.title} prefix={prefix} suffix={suffix} />
    </>
  );
}
