import { Decoder } from './components/Decoder'
import { Encoder } from './components/Encoder'
import { WaveField } from './components/WaveField'
import './App.css'

export default function App() {
  return (
    <div className="app">
      <div className="atmosphere" aria-hidden="true" />
      <WaveField />

      <header className="hero">
        <p className="brand">Acoustic Drop</p>
        <h1>Hide any file inside machine tones.</h1>
        <p className="tagline">
          Import a file, download an obfuscated multi-carrier WAV. Import that WAV to recover the
          exact file — offline, no speakers, no microphone.
        </p>
        <div className="hero-cta">
          <a className="btn btn-primary" href="#encode">
            Encode file
          </a>
          <a className="btn btn-secondary" href="#decode">
            Decode WAV
          </a>
        </div>
        <p className="privacy-note">
          Everything runs locally in your browser. Encoded tones are never played back — download
          and import only. Max file size 1 GB (memory permitting).
        </p>
      </header>

      <main className="modes">
        <Encoder />
        <Decoder />
      </main>

      <footer className="footer">
        <p>
          Protocol v6 packs scrambled file bytes into interleaved 8-carrier 4-FSK tones, then a PCM
          WAV container (reliable long-file decode). Casual inspection cannot recover the payload;
          our decoder round-trips exact bytes.
        </p>
      </footer>
    </div>
  )
}
