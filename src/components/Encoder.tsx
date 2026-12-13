import { useRef, useState } from 'react'
import { encodeTextToSamples } from '../audio/encode'
import { downloadBlob, samplesToMp3Blob } from '../audio/mp3'
import { playSamples } from '../audio/playback'
import {
  DEFAULT_MODE,
  MODES,
  type TransferMode,
  estimateDurationSeconds,
} from '../audio/protocol'

type Busy = 'idle' | 'playing' | 'encoding'

export function Encoder() {
  const [text, setText] = useState('Hello from Acoustic Drop — text as sound.')
  const [mode, setMode] = useState<TransferMode>(DEFAULT_MODE)
  const [busy, setBusy] = useState<Busy>('idle')
  const [status, setStatus] = useState('Type or paste text, then play or download.')
  const stopRef = useRef<(() => void) | null>(null)

  const eta = text ? estimateDurationSeconds(text, mode) : 0

  async function handlePlay() {
    if (!text.trim()) {
      setStatus('Enter some text to encode.')
      return
    }
    stopRef.current?.()
    setBusy('playing')
    setStatus(`Playing ${MODES[mode].label} tones (~${eta.toFixed(1)}s)…`)
    try {
      const samples = encodeTextToSamples(text, mode)
      const handle = await playSamples(samples, () => {
        setBusy('idle')
        setStatus('Playback finished. Another device can listen and decode.')
      })
      stopRef.current = handle.stop
    } catch (e) {
      setBusy('idle')
      setStatus(e instanceof Error ? e.message : 'Playback failed')
    }
  }

  function handleStop() {
    stopRef.current?.()
    stopRef.current = null
    setBusy('idle')
    setStatus('Playback stopped.')
  }

  async function handleDownload() {
    if (!text.trim()) {
      setStatus('Enter some text to encode.')
      return
    }
    setBusy('encoding')
    setStatus('Encoding MP3…')
    try {
      const samples = encodeTextToSamples(text, mode)
      const blob = await samplesToMp3Blob(samples)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      downloadBlob(blob, `acoustic-drop-${mode}-${stamp}.mp3`)
      setStatus(`Downloaded MP3 (${blob.size.toLocaleString()} bytes). Fully offline.`)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'MP3 export failed')
    } finally {
      setBusy('idle')
    }
  }

  return (
    <section className="panel encode-panel" id="encode">
      <div className="panel-head">
        <p className="panel-kicker">Encode</p>
        <h2>Turn text into tones</h2>
        <p className="panel-lead">
          Noise-hardened mid-band 4-FSK with framing, CRC, and heavy repetition — not speech.
        </p>
      </div>

      <label className="field-label" htmlFor="encode-text">
        Message
      </label>
      <textarea
        id="encode-text"
        className="text-input"
        rows={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Paste or type the text to transfer…"
        spellCheck={false}
      />

      <fieldset className="mode-fieldset">
        <legend className="field-label">Transfer mode</legend>
        <label className="mode-option">
          <input
            type="radio"
            name="encode-mode"
            checked={mode === 'robust'}
            onChange={() => setMode('robust')}
          />
          <span>
            <strong>Robust</strong> — best for TV, talk, or fan noise (slower)
          </span>
        </label>
        <label className="mode-option">
          <input
            type="radio"
            name="encode-mode"
            checked={mode === 'standard'}
            onChange={() => setMode('standard')}
          />
          <span>
            <strong>Standard</strong> — still noise-tolerant, a bit faster
          </span>
        </label>
        <p className="mode-eta">Estimated audio ~{eta.toFixed(1)}s</p>
      </fieldset>

      <div className="action-row">
        {busy === 'playing' ? (
          <button type="button" className="btn btn-ghost" onClick={handleStop}>
            Stop
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handlePlay()}
            disabled={busy !== 'idle'}
          >
            Play tones
          </button>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void handleDownload()}
          disabled={busy !== 'idle'}
        >
          {busy === 'encoding' ? 'Encoding…' : 'Download MP3'}
        </button>
      </div>

      <p className="status-line" role="status">
        {status}
      </p>
    </section>
  )
}
