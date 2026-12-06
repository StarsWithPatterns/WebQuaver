"""Generate a small test mapset (.qp) with synthetic audio, for local testing.

Usage: python3 tools/make_sample.py out.qp
"""
import io, math, struct, sys, wave, zipfile

BPM = 150.0
BEAT = 60000.0 / BPM
SR = 44100
LENGTH_MS = 24000


def make_wav():
    n = int(SR * LENGTH_MS / 1000)
    frames = bytearray()
    for i in range(n):
        t_ms = i * 1000.0 / SR
        phase = (t_ms % BEAT)
        v = 0.0
        if phase < 60:  # click on every beat
            v = math.sin(2 * math.pi * 880 * i / SR) * (1 - phase / 60) * 0.6
        v += math.sin(2 * math.pi * 220 * i / SR) * 0.08
        frames += struct.pack('<h', int(max(-1, min(1, v)) * 32767))
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(bytes(frames))
    return buf.getvalue()


def qua(keys, name, density):
    lines = [
        'AudioFile: audio.wav', 'SongPreviewTime: 2000', 'BackgroundFile: bg.png',
        'MapId: -1', 'MapSetId: -1', f'Mode: Keys{keys}', "Title: 'Test Pattern: Clicks'",
        'Artist: WebQuaver', 'Source: ', 'Tags: test', 'Creator: tools/make_sample.py',
        f'DifficultyName: {name}', 'Description: Generated test chart',
        'BPMDoesNotAffectScrollVelocity: true', 'InitialScrollVelocity: 1',
        'EditorLayers: []', 'CustomAudioSamples: []', 'SoundEffects: []',
        'TimingPoints:', f'- StartTime: 0', f'  Bpm: {BPM}',
        'SliderVelocities:', '- StartTime: 9600', '  Multiplier: 0.5', '- StartTime: 12800', '  Multiplier: 1.5',
        '- StartTime: 16000', '  Multiplier: 1',
        'HitObjects:',
    ]
    t = BEAT * 4
    i = 0
    while t < LENGTH_MS - 1500:
        lane = (i * 3 + i // keys) % keys + 1
        if i % 9 == 4:
            lines += [f'- StartTime: {int(t)}', f'  Lane: {lane}', f'  EndTime: {int(t + BEAT * 1.5)}', '  KeySounds: []']
            t += BEAT * 2
        else:
            lines += [f'- StartTime: {int(t)}', f'  Lane: {lane}', '  KeySounds: []']
            t += BEAT / density
        i += 1
    return '\n'.join(lines) + '\n'


def png():
    # 64x36 gradient PNG
    import zlib
    w, h = 64, 36
    raw = b''.join(b'\x00' + b''.join(bytes((x * 4, 40, 120 + y * 3)) for x in range(w)) for y in range(h))
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')


out = sys.argv[1] if len(sys.argv) > 1 else 'sample.qp'
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('audio.wav', make_wav())
    z.writestr('bg.png', png())
    z.writestr('easy4k.qua', qua(4, 'Easy 4K', 1))
    z.writestr('hard4k.qua', qua(4, 'Hard 4K', 2))
    z.writestr('normal7k.qua', qua(7, 'Normal 7K', 2))
print('wrote', out)
