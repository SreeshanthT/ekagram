import { spawn } from 'node:child_process'

/** What a file turned out to be, whatever it was called. */
export type Probe =
  | { kind: 'audio'; durationMs: number }
  | { kind: 'image'; format: 'png' | 'jpeg' | 'webp'; width: number; height: number }
  | { kind: 'other' }

export interface MediaTools {
  /** Reads what a local file holds. */
  probe(file: string): Promise<Probe>
  /** Writes `input`'s audio to `output` as MP3, at a steady loudness (EBU R128, -16 LUFS). */
  normalizeAudio(input: string, output: string): Promise<void>
}

/** The normalized audio's format: MP3 plays everywhere the apps run (browsers, Electron, Android). */
export const NORMALIZED_AUDIO = { mime: 'audio/mpeg', extension: 'mp3' } as const

/** A file that isn't what it should be: shown to the admin who uploaded it. */
export class MediaError extends Error {
  override name = 'MediaError'
}

/** How long one ffmpeg or ffprobe run may take before it's stopped. */
const RUN_TIMEOUT_MS = 3 * 60_000
// Only the local file: a crafted upload (a playlist, say) can't make ffmpeg fetch anything.
const LOCAL_ONLY = ['-protocol_whitelist', 'file']

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: RUN_TIMEOUT_MS })
    let out = ''
    let err = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)))
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? new Error(`${command} isn't installed on the server`) : e)
    )
    child.on('close', (code, signal) => {
      if (code === 0) resolve(out)
      else reject(new Error(`${command} ${signal ? `stopped (${signal})` : `failed (${code})`}: ${err.trim()}`))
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

/** ffmpeg and ffprobe on the server (the API image installs them). */
export function createFfmpegTools({ ffmpeg = 'ffmpeg', ffprobe = 'ffprobe' } = {}): MediaTools {
  return {
    async probe(file) {
      let out: string
      try {
        out = await run(ffprobe, [
          ...LOCAL_ONLY,
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          file
        ])
      } catch (err) {
        // ffprobe couldn't read it at all: not a file this catalog takes (or ffprobe is missing).
        if ((err as Error).message.includes("isn't installed")) throw err
        return { kind: 'other' }
      }
      return probeFrom(JSON.parse(out) as FfprobeOutput)
    },
    async normalizeAudio(input, output) {
      await run(ffmpeg, [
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
        'loudnorm=I=-16:TP=-1.5:LRA=11',
        '-ar',
        '44100',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '160k',
        output
      ])
    }
  }
}
