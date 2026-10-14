import { execFileSync, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { MediaError, createFfmpegTools, measuredFrom, probeFrom } from './media'

describe('reading what ffprobe found (#155)', () => {
  it('knows audio, with a cover picture or without', () => {
    expect(probeFrom({ streams: [{ codec_type: 'audio' }], format: { duration: '61.2345' } })).toEqual({
      kind: 'audio',
      durationMs: 61_235
    })
    expect(
      probeFrom({
        streams: [
          { codec_type: 'audio' },
          { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } }
        ],
        format: { duration: '3' }
      })
    ).toEqual({ kind: 'audio', durationMs: 3000 })
  })

  it('knows a still image of a format themes take', () => {
    expect(probeFrom({ streams: [{ codec_type: 'video', codec_name: 'png', width: 1920, height: 1080 }] })).toEqual({
      kind: 'image',
      format: 'png',
      width: 1920,
      height: 1080
    })
    expect(probeFrom({ streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 10, height: 10 }] })).toMatchObject(
      {
        format: 'jpeg'
      }
    )
  })

  it('calls anything else other: video, a GIF, silence without a length', () => {
    expect(
      probeFrom({
        streams: [{ codec_type: 'video', codec_name: 'h264', width: 1, height: 1 }, { codec_type: 'audio' }]
      })
    ).toEqual({ kind: 'other' })
    expect(probeFrom({ streams: [{ codec_type: 'video', codec_name: 'gif', width: 1, height: 1 }] })).toEqual({
      kind: 'other'
    })
    expect(probeFrom({ streams: [{ codec_type: 'audio' }], format: {} })).toEqual({ kind: 'other' })
    expect(probeFrom({})).toEqual({ kind: 'other' })
  })
})

describe('loudnorm’s measurement (#155)', () => {
  it('is read from the JSON loudnorm prints last', () => {
    const stderr = `[Parsed_loudnorm_0 @ 0x1] 
{
	"input_i" : "-33.04",
	"input_tp" : "-26.03",
	"input_lra" : "0.00",
	"input_thresh" : "-43.04",
	"output_i" : "-16.00",
	"target_offset" : "0.00"
}
`
    expect(measuredFrom(stderr)).toMatchObject({ input_i: '-33.04', input_thresh: '-43.04' })
  })

  it('is nothing for a clip too short or quiet to measure', () => {
    expect(
      measuredFrom(
        '{ "input_i" : "-inf", "input_tp" : "-inf", "input_lra" : "0.00", "input_thresh" : "-inf", "target_offset" : "inf" }'
      )
    ).toBeNull()
    expect(measuredFrom('no json here')).toBeNull()
  })
})

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

// The real tools: in CI and the API image (they aren't needed to run the rest of the tests).
describe.skipIf(!hasFfmpeg)('ffmpeg and ffprobe (#155)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ekagram-media-'))
  const tools = createFfmpegTools()
  const make = (name: string, args: string[]) => {
    const file = join(dir, name)
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, file])
    return file
  }
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  /** A file's integrated loudness (LUFS), as ffmpeg's EBU R128 meter reports it. */
  const integrated = (file: string) => {
    const { stderr } = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', 'ebur128', '-f', 'null', '-'], {
      encoding: 'utf8'
    })
    return Number(/I:\s+(-?[\d.]+) LUFS/.exec(stderr.slice(stderr.lastIndexOf('Summary')))?.[1])
  }

  it('measures audio and brings it to a steady loudness, as MP3', async () => {
    const quiet = make('quiet.wav', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-af', 'volume=0.05'])
    expect(await tools.probe(quiet)).toEqual({ kind: 'audio', durationMs: 6000 })
    const out = join(dir, 'out.mp3')
    await tools.normalizeAudio(quiet, out)
    const probe = await tools.probe(out)
    expect(probe.kind).toBe('audio')
    expect(probe.kind === 'audio' && Math.abs(probe.durationMs - 6000)).toBeLessThan(200)
    // Louder than it was: about -16 LUFS rather than the quiet original.
    expect(integrated(quiet)).toBeLessThan(-30)
    expect(Math.abs(integrated(out) - -16)).toBeLessThan(2)
  })

  it('levels a short chime too', async () => {
    const chime = make('chime.wav', ['-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.5', '-af', 'volume=0.1'])
    const out = join(dir, 'chime.mp3')
    await tools.normalizeAudio(chime, out)
    const probe = await tools.probe(out)
    expect(probe.kind === 'audio' && probe.durationMs).toBeGreaterThan(400)
  })

  it('calls a file ffmpeg can’t decode the file’s fault', async () => {
    // A WAV naming a codec ffmpeg doesn't have: it looks like 6 s of audio, but can't be played.
    const samples = Buffer.alloc(44_100 * 6 * 2, 1)
    const header = Buffer.alloc(44)
    header.write('RIFF', 0)
    header.writeUInt32LE(36 + samples.length, 4)
    header.write('WAVEfmt ', 8)
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(0x1234, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(44_100, 24)
    header.writeUInt32LE(88_200, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36)
    header.writeUInt32LE(samples.length, 40)
    const unplayable = join(dir, 'unplayable.wav')
    writeFileSync(unplayable, Buffer.concat([header, samples]))
    expect(await tools.probe(unplayable)).toEqual({ kind: 'audio', durationMs: 6000 })
    await expect(tools.normalizeAudio(unplayable, join(dir, 'never.mp3'))).rejects.toBeInstanceOf(MediaError)
  })

  it('reads images, and calls other files other', async () => {
    const png = make('theme.png', ['-f', 'lavfi', '-i', 'color=c=blue:s=1280x720:d=1', '-frames:v', '1'])
    expect(await tools.probe(png)).toEqual({ kind: 'image', format: 'png', width: 1280, height: 720 })
    const text = join(dir, 'notes.txt')
    writeFileSync(text, 'just some text')
    expect(await tools.probe(text)).toEqual({ kind: 'other' })
  })

  it('crops a picture to a square WebP from its middle', async () => {
    const wide = make('wide.png', ['-f', 'lavfi', '-i', 'color=c=red:s=1280x720:d=1', '-frames:v', '1'])
    const out = join(dir, 'square.webp')
    await tools.squareImage(wide, out, 256)
    expect(await tools.probe(out)).toEqual({ kind: 'image', format: 'webp', width: 256, height: 256 })
    const broken = join(dir, 'broken.png')
    writeFileSync(broken, Buffer.from('\x89PNG\r\n\x1a\nnot really'))
    await expect(tools.squareImage(broken, join(dir, 'never.webp'), 256)).rejects.toBeInstanceOf(MediaError)
  })

  it('cuts a preview: the first seconds, fading out', async () => {
    const long = make('long.mp3', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=30'])
    const out = join(dir, 'preview.mp3')
    await tools.previewClip(long, out, { seconds: 20, fadeSeconds: 2 })
    const probe = await tools.probe(out)
    expect(probe.kind === 'audio' && Math.abs(probe.durationMs - 20_000)).toBeLessThan(200)
    // A shorter sound: all of it.
    const short = make('short.mp3', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=6'])
    await tools.previewClip(short, out, { seconds: 20, fadeSeconds: 2 })
    const whole = await tools.probe(out)
    expect(whole.kind === 'audio' && Math.abs(whole.durationMs - 6000)).toBeLessThan(200)
  })

  it('never fetches what a crafted file points at', async () => {
    let fetched = false
    const server = createServer((_req, res) => {
      fetched = true
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const playlist = join(dir, 'upload')
    writeFileSync(playlist, `#EXTM3U\n#EXTINF:10,\nhttp://127.0.0.1:${port}/secret.wav\n`)
    expect(await tools.probe(playlist)).toEqual({ kind: 'other' })
    await expect(tools.normalizeAudio(playlist, join(dir, 'x.mp3'))).rejects.toThrow()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    expect(fetched).toBe(false)
  })
})
