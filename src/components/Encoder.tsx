import { useRef, useState } from 'react'
import { encodeFileInWorker } from '../audio/workerClient'
import { downloadBlob } from '../audio/wav'
import { MAX_FILE_BYTES, estimateDurationSeconds, payloadBitrate } from '../audio/protocol'

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function Encoder() {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState(
    'Import any file (max 1 GB). Export is a WAV of obfuscated tones — never played in the browser.',
  )
  const [dragOver, setDragOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const eta = file ? estimateDurationSeconds(file.size, file.name) : 0

  async function runEncode(f: File) {
    if (f.size > MAX_FILE_BYTES) {
      setStatus('File exceeds the 1 GB limit.')
      return
    }
    setFile(f)
    setBusy(true)
    setProgress(0)
    setStatus(`Encoding ${f.name}…`)
    try {
      const { blob } = await encodeFileInWorker(f, (p) => {
        setProgress(p.ratio)
        setStatus(p.message)
      })
      const outName = `${f.name.replace(/\.[^.]+$/, '') || 'file'}.acoustic-drop.wav`
      downloadBlob(blob, outName)
      setStatus(
        `Downloaded ${outName} (${formatBytes(blob.size)}). Import this WAV on the decode side to recover the exact file.`,
      )
      setProgress(1)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Encode failed')
      setProgress(0)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel encode-panel" id="encode">
      <div className="panel-head">
        <p className="panel-kicker">Encode</p>
        <h2>File → tone WAV</h2>
        <p className="panel-lead">
          Any file type becomes a downloadable WAV of multi-carrier obfuscated tones. Nothing is
          played through speakers. WAV keeps exact PCM so long files always decode.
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
          if (f && !busy) void runEncode(f)
        }}
      >
        <p>{file ? file.name : 'Drop a file here (max 1 GB)'}</p>
        {file ? (
          <p className="mode-eta">
            {formatBytes(file.size)} · ~{eta.toFixed(1)}s of tone audio · ~{payloadBitrate()} bps
            payload
          </p>
        ) : null}
        <div className="action-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            {busy ? 'Encoding…' : 'Import file'}
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void runEncode(f)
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
