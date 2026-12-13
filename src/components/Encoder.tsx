import { useRef, useState } from 'react'
import { encodeTextToSamples } from '../audio/encode'
import { downloadBlob, samplesToMp3Blob } from '../audio/mp3'
import { playSamples } from '../audio/playback'

type Busy = 'idle' | 'playing' | 'encoding'

export function Encoder() {
  const [text, setText] = useState('Hello from Acoustic Drop — text as sound.')
  const [busy, setBusy] = useState<Busy>('idle')
  const [status, setStatus] = useState('Type or paste text, then play or download.')
  const stopRef = useRef<(() => void) | null>(null)

  async function handlePlay() {
    if (!text.trim()) {
      setStatus('Enter some text to encode.')
      return
    }
    stopRef.current?.()
    setBusy('playing')
    setStatus('Playing acoustic tones through speakers…')
    try {
      const samples = encodeTextToSamples(text)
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
      const samples = encodeTextToSamples(text)
      const blob = await samplesToMp3Blob(samples)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      downloadBlob(blob, `acoustic-drop-${stamp}.mp3`)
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
          Parallel multi-carrier FSK with framing and CRC — not speech. Play live or save an MP3.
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
