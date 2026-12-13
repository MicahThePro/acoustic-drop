import { useCallback, useEffect, useRef, useState } from 'react'
import { decodeArrayBuffer, decodeSamples } from '../audio/decode'
import { startMicCapture, type MicSession } from '../audio/mic'

type Phase = 'idle' | 'syncing' | 'decoding' | 'success' | 'failure'

export function Decoder() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [status, setStatus] = useState('Upload audio, drop a file, or listen with the mic.')
  const [result, setResult] = useState('')
  const [listening, setListening] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const micRef = useRef<MicSession | null>(null)
  const timerRef = useRef<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const stopListen = useCallback(() => {
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    micRef.current?.stop()
    micRef.current = null
    setListening(false)
  }, [])

  useEffect(() => () => stopListen(), [stopListen])

  async function decodeFile(file: File) {
    stopListen()
    setPhase('decoding')
    setStatus(`Decoding ${file.name}…`)
    setResult('')
    try {
      const buf = await file.arrayBuffer()
      const decoded = await decodeArrayBuffer(buf)
      if (decoded.ok) {
        setPhase('success')
        setResult(decoded.text)
        setStatus('Decoded successfully — exact text recovered locally.')
      } else {
        setPhase('failure')
        setStatus(decoded.message)
      }
    } catch (e) {
      setPhase('failure')
      setStatus(e instanceof Error ? e.message : 'Could not read audio file')
    }
  }

  async function handleListen() {
    if (listening) {
      stopListen()
      setPhase('idle')
      setStatus('Microphone stopped.')
      return
    }

    setResult('')
    setPhase('syncing')
    setStatus('Listening for Acoustic Drop tones…')
    try {
      const session = await startMicCapture()
      micRef.current = session
      setListening(true)

      timerRef.current = window.setInterval(() => {
        const samples = session.getSamples()
        if (samples.length < session.sampleRate * 0.8) {
          setPhase('syncing')
          setStatus('Syncing — waiting for preamble…')
          return
        }
        setPhase('decoding')
        setStatus('Decoding captured audio…')
        const decoded = decodeSamples(samples, session.sampleRate)
        if (decoded.ok) {
          setPhase('success')
          setResult(decoded.text)
          setStatus('Live decode succeeded — exact text recovered locally.')
          stopListen()
        } else {
          setPhase('syncing')
          setStatus(`Listening… ${decoded.message}`)
        }
      }, 700)
    } catch (e) {
      setPhase('failure')
      setStatus(
        e instanceof Error
          ? e.message
          : 'Microphone permission denied or unavailable',
      )
      stopListen()
    }
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void decodeFile(file)
  }

  return (
    <section className="panel decode-panel" id="decode">
      <div className="panel-head">
        <p className="panel-kicker">Decode</p>
        <h2>Recover exact text</h2>
        <p className="panel-lead">
          From an MP3/WAV upload, drag-and-drop, or live microphone capture.
        </p>
      </div>

      <div
        className={`dropzone ${dragOver ? 'is-active' : ''}`}
        onDragEnter={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <p>Drop an encoded audio file here</p>
        <div className="action-row">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => fileRef.current?.click()}
          >
            Upload audio
          </button>
          <button
            type="button"
            className={`btn ${listening ? 'btn-ghost' : 'btn-primary'}`}
            onClick={() => void handleListen()}
          >
            {listening ? 'Stop mic' : 'Listen with mic'}
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.mp3,.wav,.ogg,.webm,.m4a"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void decodeFile(file)
            e.target.value = ''
          }}
        />
      </div>

      <p className={`status-line phase-${phase}`} role="status">
        <span className="phase-dot" aria-hidden="true" />
        {status}
      </p>

      {result ? (
        <div className="result-block">
          <label className="field-label" htmlFor="decode-result">
            Recovered text
          </label>
          <textarea
            id="decode-result"
            className="text-input result"
            rows={6}
            readOnly
            value={result}
          />
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void navigator.clipboard.writeText(result)}
          >
            Copy text
          </button>
        </div>
      ) : null}
    </section>
  )
}
