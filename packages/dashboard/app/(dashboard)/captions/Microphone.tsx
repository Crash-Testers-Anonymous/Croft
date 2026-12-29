'use client';

import { CAPTION_MAX_AGE_MS } from '@streamtool/shared/translation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { encodeWav, rms, SEGMENTER_DEFAULTS, UtteranceSegmenter } from '@/lib/captions-audio';
import { MicSession } from '@/lib/mic-session';

/** Utterances waiting to be sent; beyond this the captions would lag the voice too far. */
const MAX_WAITING = 3;
const HISTORY = 8;

/** `captions`: also on the overlay. Voice triggers listen either way. */
export function Microphone({ captions = true }: { captions?: boolean }) {
  const [state, setState] = useState<'off' | 'starting' | 'on'>('off');
  const [level, setLevel] = useState(0);
  const [sensitivity, setSensitivity] = useState(SEGMENTER_DEFAULTS.threshold);
  const [error, setError] = useState('');
  const [lines, setLines] = useState<{ id: number; text: string; heard: string }[]>([]);
  const mic = useRef(new MicSession());
  const segmenter = useRef<UtteranceSegmenter | null>(null);
  const request = useRef(new AbortController());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const nextId = useRef(0);

  const send = useCallback(
    (wav: ArrayBuffer) => {
      if (waiting.current >= MAX_WAITING) {
        setError('Speech-to-text is falling behind: skipped a sentence.');
        return;
      }
      waiting.current++;
      const generation = mic.current.current();
      const spoken = Date.now();
      queue.current = queue.current.then(async () => {
        // Stop drops what is still waiting; a sentence that is seconds old is not worth showing.
        const dropped = () => generation !== mic.current.current();
        try {
          if (dropped() || Date.now() - spoken > CAPTION_MAX_AGE_MS) return;
          const res = await fetch(`/api/captions/audio${captions ? '' : '?show=0'}`, {
            method: 'POST',
            headers: { 'content-type': 'audio/wav' },
            body: wav,
            signal: request.current.signal,
          });
          const body = await res.json().catch(() => ({}));
          if (dropped()) return;
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          setError(body.dropped ? 'Speech-to-text is too slow: skipped a sentence.' : '');
          if (body.text) {
            const id = nextId.current++;
            const heard = (body.heard ?? [])
              .map((h: { name: string; word: string }) => `${h.name}: ${h.word}`)
              .join(', ');
            setLines((old) => [{ id, text: body.text, heard }, ...old].slice(0, HISTORY));
          }
        } catch (err) {
          if (!dropped()) setError((err as Error).message);
        } finally {
          waiting.current--;
        }
      });
    },
    [captions],
  );

  const stop = useCallback(() => {
    mic.current.stop();
    request.current.abort();
    request.current = new AbortController();
    segmenter.current = null;
    setState('off');
    setLevel(0);
  }, []);

  useEffect(() => {
    // Leaving the page, by a link or by closing it, always ends the microphone.
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);

  async function start() {
    setError('');
    // Reached through a sidebar link, this document still has the previous page's header, which
    // blocks the microphone. A real page load picks up this page's.
    const policy = (document as { featurePolicy?: { allowsFeature(name: string): boolean } })
      .featurePolicy;
    if (policy && !policy.allowsFeature('microphone')) {
      window.location.reload();
      return;
    }
    setState('starting');
    try {
      const started = await mic.current.start(
        () =>
          navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
          }),
        (stream) => {
          const context = new AudioContext();
          const cut = new UtteranceSegmenter(context.sampleRate, {
            ...SEGMENTER_DEFAULTS,
            threshold: sensitivity,
          });
          const source = context.createMediaStreamSource(stream);
          // ScriptProcessor rather than an AudioWorklet: it needs no separately loaded module,
          // which the dashboard's script policy would refuse.
          const processor = context.createScriptProcessor(4096, 1, 1);
          const silent = context.createGain();
          silent.gain.value = 0;
          processor.onaudioprocess = (event) => {
            const block = event.inputBuffer.getChannelData(0);
            setLevel(rms(block));
            const utterance = cut.push(block);
            if (utterance) send(encodeWav(utterance, context.sampleRate));
          };
          source.connect(processor).connect(silent).connect(context.destination);
          segmenter.current = cut;
          return () => {
            processor.onaudioprocess = null;
            void context.close();
          };
        },
      );
      if (started) {
        setState('on');
        // Wakes the speech server up, which can take it many seconds, before the first real sentence.
        send(encodeWav(new Float32Array(8000), 16_000));
      }
    } catch (err) {
      setState('off');
      setError(`Microphone: ${(err as Error).message}`);
    }
  }

  return (
    <div className="form-card">
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <button type="button" className="btn primary" onClick={state === 'off' ? start : stop}>
          {state === 'off' ? 'Start' : 'Stop'} {captions ? 'captions' : 'listening'}
        </button>
        <meter
          min={0}
          max={0.2}
          value={level}
          aria-label="Microphone level"
          style={{ width: 200 }}
        />
        <span className={state === 'on' ? 'pill live' : 'pill'}>
          {{ off: 'off', starting: 'waiting for the microphone', on: 'listening' }[state]}
        </span>
      </div>
      <div className="field">
        <label htmlFor="captions_sensitivity">Noise gate</label>
        <input
          id="captions_sensitivity"
          type="range"
          min={0.003}
          max={0.08}
          step={0.001}
          value={sensitivity}
          onChange={(e) => {
            const value = Number(e.target.value);
            setSensitivity(value);
            if (segmenter.current) segmenter.current.options.threshold = value;
          }}
        />
        <div className="hint">Raise it if background noise is heard as speech.</div>
      </div>
      {error ? (
        <div className="callout danger" role="alert">
          <div>{error}</div>
        </div>
      ) : null}
      <ul>
        {lines.map((line) => (
          <li key={line.id}>
            {line.text}
            {line.heard ? <span className="pill live"> {line.heard}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
