"""Generate an original 4-note *synthetic vowel* for F0/SVC plumbing tests only.
Not a human performance, final personality voice, copyrighted song, or singing-quality acceptance.
There are no downloaded voices, lyrics, backing tracks, or TTS time-stretching.
"""
import json
import math
from pathlib import Path
import struct
import wave

ROOT = Path(__file__).resolve().parents[1] / 'voice-worker/fixtures'
RATE = 44100
NOTES = [220.0, 261.625565, 293.664768, 246.941651]  # Original technical phrase, not a named melody.


def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    samples = []
    phase = 0.0
    for note in NOTES:
        for index in range(int(RATE * 0.8)):
            t = index / RATE
            fundamental = note * (1 + 0.008 * math.sin(2 * math.pi * 5 * t))
            phase += 2 * math.pi * fundamental / RATE
            envelope = min(1.0, t / 0.06, (0.8 - t) / 0.1)
            value = 0.0
            for harmonic in range(1, 23):
                hz = harmonic * fundamental
                formants = sum(math.exp(-0.5 * ((hz - center) / width) ** 2) * strength
                               for center, width, strength in [(700, 110, 1.0), (1200, 150, 0.6), (2500, 230, 0.25)])
                value += math.sin(harmonic * phase) * (0.06 / harmonic + formants * 0.16)
            samples.append(max(-32767, min(32767, int(value * envelope * 28000))))
    path = ROOT / 'synthetic-original-vowel-source.wav'
    with wave.open(str(path), 'wb') as stream:
        stream.setnchannels(1); stream.setsampwidth(2); stream.setframerate(RATE)
        stream.writeframes(struct.pack('<' + 'h' * len(samples), *samples))
    (ROOT / 'synthetic-original-vowel-source.json').write_text(json.dumps({
        'syntheticFixture': True, 'purpose': '44.1kHz F0-conditioned SVC technical execution only',
        'notHumanSinging': True, 'notQualityAcceptance': True, 'originalNotesHz': NOTES,
        'source': 'local mathematical formant oscillator; no downloads; not TTS speed change',
    }, indent=2), encoding='utf-8')
    print(path)


if __name__ == '__main__':
    main()
