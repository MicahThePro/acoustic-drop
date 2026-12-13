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
        <h1>Send text through the air as sound.</h1>
        <p className="tagline">
          Offline-first tones — encode locally, decode exactly, no internet required.
        </p>
        <div className="hero-cta">
          <a className="btn btn-primary" href="#encode">
            Encode text
          </a>
          <a className="btn btn-secondary" href="#decode">
            Decode audio
          </a>
        </div>
        <p className="privacy-note">
          Everything runs on this device. Encode and decode never leave your browser.
        </p>
      </header>

      <main className="modes">
        <Encoder />
        <Decoder />
      </main>

      <footer className="footer">
        <p>
          Acoustic Drop defaults to Robust mode for real rooms (TV/talk/fan): slower
          mid-band 4-FSK with heavy repetition. Machine audio, not speech — fully local.
        </p>
      </footer>
    </div>
  )
}
