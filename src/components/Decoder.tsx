import { useRef, useState } from 'react'
import { decodeAudioInWorker } from '../audio/workerClient'
import { downloadBlob } from '../audio/wav'

export function Decoder() {
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState(
    'Import an Acoustic Drop WAV to recover the exact original file. Long files decode in a background worker.',
  )
  const [dragOver, setDragOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  async function runDecode(f: File) {
    setBusy(true)
    setProgress(0)
    setStatus(`Decoding ${f.name}…`)
    try {
      const recovered = await decodeAudioInWorker(f, (p) => {
        setProgress(p.ratio)
        setStatus(p.message)
      })
      const blob = new Blob([new Uint8Array(recovered.data)], {
        type: recovered.mime || 'application/octet-stream',
      })
      downloadBlob(blob, recovered.name || 'recovered.bin')
      setStatus(
        `Recovered ${recovered.name} (${recovered.data.length.toLocaleString()} bytes) and started download.`,
      )
      setProgress(1)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Decode failed')
      setProgress(0)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel decode-panel" id="decode">
      <div className="panel-head">
        <p className="panel-kicker">Decode</p>
        <h2>Tone WAV → file</h2>
        <p className="panel-lead">
          Import the encoded WAV to download the exact original bytes. All processing stays on this
          device. Legacy MP3s are attempted when the browser can decode them.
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
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          const f = e.dataTransfer.files?.[0]
          if (f && !busy) void runDecode(f)
        }}
      >
        <p>Drop an Acoustic Drop WAV here</p>
        <div className="action-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            {busy ? 'Decoding…' : 'Import WAV'}
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="audio/wav,audio/wave,audio/x-wav,.wav,audio/mpeg,audio/mp3,.mp3"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void runDecode(f)
            e.target.value = ''
          }}
        />
      </div>

      {busy || progress > 0 ? (
        <div className="progress-track" aria-hidden="true">
          <div className="progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      ) : null}

      <p className="status-line" role="status">
        {status}
      </p>
    </section>
  )
}
