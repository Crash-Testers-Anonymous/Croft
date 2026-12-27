'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { encodeWav, rms, SEGMENTER_DEFAULTS, UtteranceSegmenter } from '@/lib/captions-audio';

/** Utterances waiting to be sent; beyond this the captions would lag the voice too far. */
const MAX_WAITING = 3;
const HISTORY = 8;

export function Microphone() {
  const [running, setRunning] = useState(false);
  const [level, setLevel] = useState(0);
  const [sensitivity, setSensitivity] = useState(SEGMENTER_DEFAULTS.threshold);
  const [error, setError] = useState('');
  const [lines, setLines] = useState<{ id: number; text: string; translation: string }[]>([]);
  const session = useRef<{ stop: () => void; segmenter: UtteranceSegmenter } | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const nextId = useRef(0);

  const send = useCallback((wav: ArrayBuffer) => {
    if (waiting.current >= MAX_WAITING) {
      setError('Speech-to-text is falling behind: skipped a sentence.');
      return;
    }
    waiting.current++;
    queue.current = queue.current.then(async () => {
      try {
        const res = await fetch('/api/captions/audio', {
          method: 'POST',
          headers: { 'content-type': 'audio/wav' },
          body: wav,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        setError('');
        if (body.text) {
          const id = nextId.current++;
          setLines((old) => [{ id, ...body }, ...old].slice(0, HISTORY));
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        waiting.current--;
      }
    });
  }, []);

  const stop = useCallback(() => {
    session.current?.stop();
    session.current = null;
    setRunning(false);
    setLevel(0);
  }, []);

  useEffect(() => stop, [stop]);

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
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      const context = new AudioContext();
      const segmenter = new UtteranceSegmenter(context.sampleRate, {
        ...SEGMENTER_DEFAULTS,
        threshold: sensitivity,
      });
      const source = context.createMediaStreamSource(stream);
      // ScriptProcessor rather than an AudioWorklet: it needs no separately loaded module, which
      // the dashboard's script policy would refuse.
      const processor = context.createScriptProcessor(4096, 1, 1);
      const silent = context.createGain();
      silent.gain.value = 0;
      processor.onaudioprocess = (event) => {
        const block = event.inputBuffer.getChannelData(0);
        setLevel(rms(block));
        const utterance = segmenter.push(block);
        if (utterance) send(encodeWav(utterance, context.sampleRate));
      };
      source.connect(processor).connect(silent).connect(context.destination);
      session.current = {
        segmenter,
        stop: () => {
          processor.onaudioprocess = null;
          for (const track of stream.getTracks()) track.stop();
          void context.close();
        },
      };
      setRunning(true);
    } catch (err) {
      setError(`Microphone: ${(err as Error).message}`);
    }
  }

  return (
    <div className="form-card">
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <button type="button" className="btn primary" onClick={running ? stop : start}>
          {running ? 'Stop captions' : 'Start captions'}
        </button>
        <meter
          min={0}
          max={0.2}
          value={level}
          aria-label="Microphone level"
          style={{ width: 200 }}
        />
        <span className={running ? 'pill live' : 'pill'}>{running ? 'listening' : 'off'}</span>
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
            if (session.current) session.current.segmenter.options.threshold = value;
          }}
        />
        <div className="hint">Raise it if background noise produces captions.</div>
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
            {line.translation ? <span className="hint"> → {line.translation}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
