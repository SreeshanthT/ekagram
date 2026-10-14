import { spawn } from 'node:child_process'

/** What a file turned out to be, whatever it was called. */
export type Probe =
  | { kind: 'audio'; durationMs: number }
  | { kind: 'image'; format: 'png' | 'jpeg' | 'webp'; width: number; height: number }
  | { kind: 'other' }

export interface MediaTools {
  /** Reads what a local file holds. Throws only for the server's trouble (a timeout, a missing tool). */
  probe(file: string, signal?: AbortSignal): Promise<Probe>
  /** Writes `input`'s audio to `output` as MP3 at a steady loudness (EBU R128, -16 LUFS). A file
   *  ffmpeg can't decode is a MediaError; anything else is the server's trouble. */
  normalizeAudio(input: string, output: string, signal?: AbortSignal): Promise<void>
  /** Writes `input` (an image) to `output` as a `size`×`size` WebP, cropped from its middle. A file
   *  ffmpeg can't decode is a MediaError. */
  squareImage(input: string, output: string, size: number, signal?: AbortSignal): Promise<void>
  /** Writes the first `seconds` of `input` (normalized audio) to `output` as MP3, fading out over its
   *  last `fadeSeconds`. */
  previewClip(
    input: string,
    output: string,
    clip: { seconds: number; fadeSeconds: number },
    signal?: AbortSignal
  ): Promise<void>
}

/** The normalized audio's format: MP3 plays everywhere the apps run (browsers, Electron, Android). */
export const NORMALIZED_AUDIO = { mime: 'audio/mpeg', extension: 'mp3' } as const
/** A sound's picture, as stored. */
export const SQUARE_IMAGE = { mime: 'image/webp', extension: 'webp' } as const

/** A file that isn't what it should be: shown to the admin who uploaded it, and not tried again. */
export class MediaError extends Error {
  override name = 'MediaError'
}

/** The tool ran and said no (exit code): about the file, unlike a timeout, a signal or a missing tool. */
class ToolRefused extends Error {}

/** How long one ffmpeg or ffprobe run may take before it's stopped. */
const RUN_TIMEOUT_MS = 3 * 60_000
// Only the local file: a crafted upload (a playlist, say) can't make ffmpeg fetch anything.
const LOCAL_ONLY = ['-protocol_whitelist', 'file']
const TARGET = 'I=-16:TP=-1.5:LRA=11'

/** Runs a tool; resolves with what it wrote (stdout, stderr). */
function run(command: string, args: string[], signal?: AbortSignal): Promise<{ out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: RUN_TIMEOUT_MS, signal })
    let out = ''
    let err = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-8000)))
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? new Error(`${command} isn't installed on the server`) : e)
    )
    child.on('close', (code, killedBy) => {
      if (code === 0) resolve({ out, err })
      else if (code !== null) reject(new ToolRefused(`${command} failed (${code}): ${err.trim().slice(-500)}`))
      else reject(new Error(`${command} stopped (${killedBy})`))
    })
  })
}

interface FfprobeOutput {
  streams?: {
    codec_type?: string
    codec_name?: string
    width?: number
    height?: number
    disposition?: { attached_pic?: number }
  }[]
  format?: { format_name?: string; duration?: string }
}

/** What ffprobe's JSON says the file is. */
export function probeFrom(data: FfprobeOutput): Probe {
  const streams = data.streams ?? []
  // A cover picture in an MP3 shows up as a video stream: it's still audio.
  const video = streams.filter((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.filter((s) => s.codec_type === 'audio')
  const duration = Number(data.format?.duration)
  if (audio.length > 0 && video.length === 0 && Number.isFinite(duration) && duration > 0) {
    return { kind: 'audio', durationMs: Math.round(duration * 1000) }
  }
  const formats: Record<string, 'png' | 'jpeg' | 'webp'> = { png: 'png', mjpeg: 'jpeg', webp: 'webp' }
  const [still] = video
  const format = still?.codec_name ? formats[still.codec_name] : undefined
  if (video.length === 1 && audio.length === 0 && format && still!.width && still!.height) {
    return { kind: 'image', format, width: still!.width, height: still!.height }
  }
  return { kind: 'other' }
}

/** loudnorm's first-pass measurement, from the JSON it prints last; null if it measured nothing usable
 *  (a clip too short or silent to have a loudness). */
export function measuredFrom(stderr: string): Record<string, string> | null {
  const json = stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1)
  try {
    const m = JSON.parse(json) as Record<string, string>
    const keys = ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset']
    return keys.every((k) => Number.isFinite(Number(m[k]))) ? m : null
  } catch {
    return null
  }
}

/** ffmpeg and ffprobe on the server (the API image installs them). */
export function createFfmpegTools({ ffmpeg = 'ffmpeg', ffprobe = 'ffprobe' } = {}): MediaTools {
  const encode = (input: string, output: string, filter: string, signal?: AbortSignal) =>
    run(
      ffmpeg,
      [
        ...LOCAL_ONLY,
        '-v',
        'error',
        '-y',
        '-i',
        input,
        '-vn',
        '-map_metadata',
        '-1',
        '-af',
        filter,
        '-ar',
        '44100',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '160k',
        output
      ],
      signal
    )
  return {
    async probe(file, signal) {
      try {
        const { out } = await run(
          ffprobe,
          [...LOCAL_ONLY, '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
          signal
        )
        return probeFrom(JSON.parse(out) as FfprobeOutput)
      } catch (err) {
        // ffprobe read it and couldn't make sense of it: not a file this catalog takes.
        if (err instanceof ToolRefused) return { kind: 'other' }
        throw err
      }
    },
    async normalizeAudio(input, output, signal) {
      try {
        // Two passes: measure, then one gain for the whole file (keeping its dynamics). A clip too
        // short to measure is levelled as it plays instead.
        const { err } = await run(
          ffmpeg,
          [
            ...LOCAL_ONLY,
            '-hide_banner',
            '-i',
            input,
            '-vn',
            '-af',
            `loudnorm=${TARGET}:print_format=json`,
            '-f',
            'null',
            '-'
          ],
          signal
        )
        const m = measuredFrom(err)
        const filter = m
          ? `loudnorm=${TARGET}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`
          : `loudnorm=${TARGET}`
        await encode(input, output, filter, signal)
      } catch (err) {
        if (err instanceof ToolRefused) throw new MediaError('This audio couldn’t be read. Try exporting it again.')
        throw err
      }
    },
    async squareImage(input, output, size, signal) {
      try {
        await run(
          ffmpeg,
          [
            ...LOCAL_ONLY,
            '-v',
            'error',
            '-y',
            '-i',
            input,
            '-map_metadata',
            '-1',
            '-frames:v',
            '1',
            // Fills the square, then keeps its middle.
            '-vf',
            `scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size}`,
            '-c:v',
            'libwebp',
            '-quality',
            '85',
            output
          ],
          signal
        )
      } catch (err) {
        if (err instanceof ToolRefused) throw new MediaError('This image couldn’t be read. Try saving it again.')
        throw err
      }
    },
    async previewClip(input, output, { seconds, fadeSeconds }, signal) {
      // Made from the normalized file the server just wrote: anything failing here is the server's.
      await encode(
        input,
        output,
        `atrim=0:${seconds},afade=t=out:st=${Math.max(0, seconds - fadeSeconds)}:d=${fadeSeconds}`,
        signal
      )
    }
  }
}
