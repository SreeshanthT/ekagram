import { execFileSync, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createFfmpegTools, probeFrom } from './media'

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

  it('reads images, and calls other files other', async () => {
    const png = make('theme.png', ['-f', 'lavfi', '-i', 'color=c=blue:s=1280x720:d=1', '-frames:v', '1'])
    expect(await tools.probe(png)).toEqual({ kind: 'image', format: 'png', width: 1280, height: 720 })
    const text = join(dir, 'notes.txt')
    writeFileSync(text, 'just some text')
    expect(await tools.probe(text)).toEqual({ kind: 'other' })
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
