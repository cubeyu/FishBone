import path from 'node:path'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import { execFile } from 'node:child_process'
import { nativeImage } from 'electron'
import type { Material, MaterialDetails, MaterialKind, MaterialMetadata } from '../shared/models'

/* ────────────────────────── ffprobe 定位与执行 ────────────────────────── */

type ProbeStream = {
  codec_type?: string
  codec_name?: string
  profile?: string
  width?: number
  height?: number
  pix_fmt?: string
  bits_per_raw_sample?: string
  bits_per_sample?: number
  level?: number
  color_range?: string
  color_space?: string
  color_transfer?: string
  sample_aspect_ratio?: string
  display_aspect_ratio?: string
  r_frame_rate?: string
  avg_frame_rate?: string
  duration?: string
  duration_ts?: number
  bit_rate?: string
  nb_frames?: string
  sample_fmt?: string
  sample_rate?: string
  channels?: number
  disposition?: { attached_pic?: number }
}

type ProbeJson = {
  streams?: ProbeStream[]
  format?: { format_name?: string; duration?: string; bit_rate?: string; size?: string }
}

let ffprobePromise: Promise<string | null> | null = null

function runExecutable(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

function ffprobeCandidates(): string[] {
  const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
  const list = [
    process.env.FISHBONE_FFPROBE,
    process.resourcesPath ? path.join(process.resourcesPath, exe) : undefined,
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', exe) : undefined,
  ]
  if (process.platform === 'darwin') list.push('/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe')
  else if (process.platform === 'win32') list.push('C:\\ffmpeg\\bin\\ffprobe.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffprobe.exe')
  else list.push('/usr/bin/ffprobe', '/usr/local/bin/ffprobe')
  list.push(exe)
  return list.filter((item): item is string => Boolean(item))
}

/** 找本机可用的 ffprobe（PATH、Homebrew、应用资源目录）；找不到时返回 null。 */
function resolveFfprobe(): Promise<string | null> {
  if (!ffprobePromise) {
    ffprobePromise = (async () => {
      for (const candidate of ffprobeCandidates()) {
        if (candidate.includes(path.sep) && !fs.existsSync(candidate)) continue
        try {
          await runExecutable(candidate, ['-version'], 4000)
          return candidate
        } catch { /* 换下一个候选 */ }
      }
      return null
    })()
  }
  return ffprobePromise
}

async function probeWithFfprobe(absPath: string): Promise<ProbeJson | null> {
  const ffprobe = await resolveFfprobe()
  if (!ffprobe) return null
  try {
    const stdout = await runExecutable(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath], 15000)
    return JSON.parse(stdout) as ProbeJson
  } catch {
    return null
  }
}

/* ────────────────────────── 字段整理 ────────────────────────── */

const num = (value: unknown): number | undefined => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

const clean = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.toLowerCase() === 'unknown' || text.toLowerCase() === 'n/a') return undefined
  return text
}

function gcd(a: number, b: number): number {
  while (b) { const t = a % b; a = b; b = t }
  return a
}

/** 最简整数宽高比：780 × 1688 → 195:422 */
function ratioLabel(width: number, height: number): string {
  const g = gcd(Math.round(width), Math.round(height)) || 1
  return `${Math.round(width / g)}:${Math.round(height / g)}`
}

function formatLabel(name: string): string | undefined {
  const ext = path.extname(name).toLowerCase()
  if (!ext) return undefined
  const raw = ext.slice(1).toUpperCase()
  if (raw === 'JPG') return 'JPEG'
  if (raw === 'TIF') return 'TIFF'
  return raw
}

const VIDEO_CODEC_LABELS: Record<string, string> = {
  h264: 'H.264 / AVC', hevc: 'H.265 / HEVC', h265: 'H.265 / HEVC', vp8: 'VP8', vp9: 'VP9', av1: 'AV1',
  mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', mjpeg: 'MJPEG', prores: 'ProRes', dnxhd: 'DNxHD', theora: 'Theora',
  gif: 'GIF', png: 'PNG', webp: 'WebP', jpeg: 'JPEG', bmp: 'BMP', tiff: 'TIFF', svg: 'SVG', heic: 'HEIC', avif: 'AVIF',
}

const AUDIO_CODEC_LABELS: Record<string, string> = {
  aac: 'AAC', mp3: 'MP3', mp2: 'MP2', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', alac: 'ALAC',
  ac3: 'AC-3', eac3: 'E-AC-3', dts: 'DTS', truehd: 'TrueHD', wavpack: 'WavPack', ape: 'APE', wma: 'WMA',
}

function codecLabel(codec: string | undefined, kind: 'video' | 'audio'): string | undefined {
  if (!codec) return undefined
  const lower = codec.toLowerCase()
  if (kind === 'video') return VIDEO_CODEC_LABELS[lower] ?? codec.toUpperCase()
  if (lower.startsWith('pcm')) return 'PCM'
  return AUDIO_CODEC_LABELS[lower] ?? codec.toUpperCase()
}

function parseRate(rate: string | undefined): number | undefined {
  if (!rate) return undefined
  const [n, d] = rate.split('/').map(Number)
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return undefined
  const value = n / d
  return value > 0 ? value : undefined
}

/** 从 pix_fmt 读 alpha；不确定时返回 undefined（不显示该行）。 */
function alphaFromPixFmt(pixFmt: string | undefined): boolean | undefined {
  if (!pixFmt) return undefined
  const p = pixFmt.toLowerCase()
  if (/^(rgba|bgra|argb|abgr|yuva|ya8|ya16|gbrap|pal8)/.test(p)) return true
  if (/(rgba|bgra|argb|abgr|yuva)/.test(p)) return true
  return false
}

function chromaFromPixFmt(pixFmt: string | undefined): string | undefined {
  if (!pixFmt) return undefined
  const p = pixFmt.toLowerCase()
  if (p.includes('420') || p === 'nv12' || p === 'nv21' || p.startsWith('p01')) return '4:2:0'
  if (p.includes('422') || p.startsWith('p21')) return '4:2:2'
  if (p.includes('444') || p === 'ayuv' || p === 'vuya') return '4:4:4'
  if (p.startsWith('yuv411') || p.startsWith('yuvj411')) return '4:1:1'
  if (p.startsWith('gray')) return '4:0:0'
  if (/^(rgb|bgr|gbr|argb|rgba|bgra|abgr)/.test(p)) return 'RGB'
  return undefined
}

function bitDepthFromPixFmt(pixFmt: string | undefined, raw: unknown): number | undefined {
  const explicit = num(raw)
  if (explicit && explicit >= 8) return explicit
  if (!pixFmt) return undefined
  const match = /(\d{1,2})(?:le|be)$/.exec(pixFmt.toLowerCase())
  if (match) {
    const depth = Number(match[1])
    if (depth >= 8) return depth
  }
  return 8
}

/** 动态范围：PQ (smpte2084) / HLG (arib-std-b67) 视为 HDR，其余 SDR。 */
function dynamicRangeFrom(transfer: string | undefined): string {
  const t = (transfer ?? '').toLowerCase()
  if (t === 'smpte2084' || t === 'arib-std-b67') return 'HDR'
  return 'SDR'
}

function compressionModeOf(codec: string | undefined): 'lossy' | 'lossless' | undefined {
  if (!codec) return undefined
  const c = codec.toLowerCase()
  if (c.startsWith('pcm') || ['flac', 'alac', 'wavpack', 'ape', 'truehd', 'tta'].includes(c)) return 'lossless'
  return 'lossy'
}

function levelLabel(codec: string | undefined, level: number | undefined): string | undefined {
  if (!level || level <= 0) return undefined
  const c = (codec ?? '').toLowerCase()
  if (c === 'h264') return (level / 10).toFixed(1)
  if (c === 'hevc') return (level / 30).toFixed(1)
  return String(level)
}

/** 视频「是否可流式传输」：MP4/MOV 的 moov 原子是否排在 mdat 之前（fast start）。 */
function mp4FastStart(absPath: string): boolean | undefined {
  const ext = path.extname(absPath).toLowerCase()
  if (!['.mp4', '.m4v', '.mov', '.m4a'].includes(ext)) return undefined
  let fd: number
  try { fd = fs.openSync(absPath, 'r') } catch { return undefined }
  try {
    const total = fs.fstatSync(fd).size
    const header = Buffer.alloc(16)
    let pos = 0
    let moov = -1
    let mdat = -1
    while (pos + 8 <= total) {
      if (fs.readSync(fd, header, 0, 8, pos) < 8) break
      let atomSize = header.readUInt32BE(0)
      const type = header.toString('ascii', 4, 8)
      if (atomSize === 1) {
        if (fs.readSync(fd, header, 8, 8, pos + 8) < 8) break
        atomSize = Number(header.readBigUInt64BE(8))
      } else if (atomSize === 0) {
        atomSize = total - pos
      }
      if (atomSize < 8) break
      if (type === 'moov' && moov < 0) moov = pos
      if (type === 'mdat' && mdat < 0) mdat = pos
      if (moov >= 0 && mdat >= 0) break
      pos += atomSize
    }
    if (moov < 0) return undefined
    if (mdat < 0) return undefined
    return moov < mdat
  } catch {
    return undefined
  } finally {
    try { fs.closeSync(fd) } catch { /* ignore */ }
  }
}

function mapProbe(kind: MaterialKind, json: ProbeJson, name: string): MaterialMetadata {
  const meta: MaterialMetadata = {}
  const format = formatLabel(name)
  if (format) meta.format = format

  const streams = json.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  const audio = streams.find((s) => s.codec_type === 'audio')
  const fmt = json.format ?? {}

  if (kind === 'image') {
    if (video) {
      const w = num(video.width)
      const h = num(video.height)
      if (w && h) {
        meta.width = w
        meta.height = h
        meta.aspectRatio = ratioLabel(w, h)
      }
      meta.dynamicRange = dynamicRangeFrom(video.color_transfer)
      const alpha = alphaFromPixFmt(video.pix_fmt)
      if (alpha !== undefined) meta.hasAlpha = alpha
    }
    return meta
  }

  const duration = num(fmt.duration) ?? num(video?.duration) ?? num(audio?.duration)
  if (duration) meta.durationSec = duration
  const overall = num(fmt.bit_rate) ?? (duration && num(fmt.size) ? (num(fmt.size)! * 8) / duration : undefined)
  if (overall) meta.overallBitrate = overall

  if (kind === 'video') {
    if (video) {
      const w = num(video.width)
      const h = num(video.height)
      if (w && h) {
        meta.width = w
        meta.height = h
        meta.aspectRatio = ratioLabel(w, h)
      }
      meta.videoCodec = codecLabel(video.codec_name, 'video')
      meta.videoProfile = clean(video.profile)
      meta.videoLevel = levelLabel(video.codec_name, num(video.level))
      meta.frameRate = parseRate(video.avg_frame_rate) ?? parseRate(video.r_frame_rate)
      meta.displayAspectRatio = clean(video.display_aspect_ratio)
      meta.chromaSubsampling = chromaFromPixFmt(video.pix_fmt)
      meta.colorSpace = clean(video.color_space)
      meta.colorRange = clean(video.color_range)
      meta.videoBitDepth = bitDepthFromPixFmt(video.pix_fmt, video.bits_per_raw_sample)
      meta.videoBitrate = num(video.bit_rate)
      meta.frameCount = num(video.nb_frames)
      meta.dynamicRange = dynamicRangeFrom(video.color_transfer)
      const alpha = alphaFromPixFmt(video.pix_fmt)
      if (alpha !== undefined) meta.hasAlpha = alpha
    }
    if (audio) {
      meta.audioCodec = codecLabel(audio.codec_name, 'audio')
      meta.audioProfile = clean(audio.profile)
      meta.sampleRate = num(audio.sample_rate)
      meta.channels = num(audio.channels)
      meta.audioBitDepth = num(audio.bits_per_raw_sample) ?? num(audio.bits_per_sample) ?? 16
      meta.sampleFormat = clean(audio.sample_fmt)
      meta.compressionMode = compressionModeOf(audio.codec_name)
      meta.audioBitrate = num(audio.bit_rate)
      meta.totalSamples = sampleCountOf(audio, duration)
    }
    return meta
  }

  if (kind === 'audio') {
    if (audio) {
      meta.audioCodec = codecLabel(audio.codec_name, 'audio')
      meta.audioProfile = clean(audio.profile)
      meta.sampleRate = num(audio.sample_rate)
      meta.channels = num(audio.channels)
      meta.audioBitDepth = num(audio.bits_per_raw_sample) ?? num(audio.bits_per_sample) ?? 16
      meta.sampleFormat = clean(audio.sample_fmt)
      meta.compressionMode = compressionModeOf(audio.codec_name)
      meta.audioBitrate = num(audio.bit_rate)
      meta.totalSamples = sampleCountOf(audio, duration)
    }
    return meta
  }

  return meta
}

function sampleCountOf(audio: ProbeStream, duration: number | undefined): number | undefined {
  const durationTs = num(audio.duration_ts)
  if (durationTs) return Math.round(durationTs)
  const rate = num(audio.sample_rate)
  if (rate && duration) return Math.round(rate * duration)
  return undefined
}

/* ────────────────────────── 无 ffprobe 时的兜底 ────────────────────────── */

function svgSize(source: string): { width: number; height: number } | undefined {
  const tag = /<svg\b[^>]*>/i.exec(source)?.[0]
  if (!tag) return undefined
  const w = /\bwidth\s*=\s*["']\s*([\d.]+)/i.exec(tag)?.[1]
  const h = /\bheight\s*=\s*["']\s*([\d.]+)/i.exec(tag)?.[1]
  if (w && h) return { width: Math.round(Number(w)), height: Math.round(Number(h)) }
  const viewBox = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)/i.exec(tag)
  if (viewBox) return { width: Math.round(Number(viewBox[1])), height: Math.round(Number(viewBox[2])) }
  return undefined
}

async function imageFallback(absPath: string): Promise<Partial<MaterialMetadata>> {
  const size = nativeImage.createFromPath(absPath).getSize()
  if (size.width > 0 && size.height > 0) {
    return {
      width: size.width,
      height: size.height,
      aspectRatio: ratioLabel(size.width, size.height),
      dynamicRange: 'SDR',
    }
  }
  if (path.extname(absPath).toLowerCase() === '.svg') {
    const source = await fsp.readFile(absPath, 'utf8').catch(() => '')
    const parsed = svgSize(source)
    if (parsed) return { ...parsed, aspectRatio: ratioLabel(parsed.width, parsed.height), dynamicRange: 'SDR', hasAlpha: true }
  }
  return {}
}

/* ────────────────────────── 图片主色 ────────────────────────── */

/** 1×1 红色 PNG：用来自检 nativeImage.toBitmap 的通道顺序（平台相关）。 */
const RED_PROBE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

let channelOrder: 'rgba' | 'bgra' | null = null

function bitmapIsBgra(): boolean {
  if (!channelOrder) {
    try {
      const probe = nativeImage.createFromDataURL(RED_PROBE).toBitmap()
      /* 红色图：R 通道为 255；小端下 BGRA 会先读到 0，RGBA 会先读到 255。 */
      channelOrder = probe.length >= 4 && probe[0] < 16 ? 'bgra' : 'rgba'
    } catch {
      channelOrder = 'bgra'
    }
  }
  return channelOrder === 'bgra'
}

const hex2 = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')

/**
 * 图片主色：缩小到 ≤48px 的缩略图，按 4bit 通道聚类计数，再贪心挑最多 8 个差异明显的颜色。
 * nativeImage 读不了的格式（如部分 HEIC）直接返回空数组，不影响其他元数据。
 */
function extractPalette(absPath: string): string[] {
  let icon
  try { icon = nativeImage.createFromPath(absPath) } catch { return [] }
  if (icon.isEmpty()) return []
  const full = icon.getSize()
  if (!full.width || !full.height) return []
  const maxSide = Math.max(full.width, full.height)
  const thumb = maxSide > 48 ? icon.resize({ width: Math.max(1, Math.round((full.width * 48) / maxSide)) }) : icon
  const { width, height } = thumb.getSize()
  const bitmap = thumb.toBitmap()
  if (!width || !height || bitmap.length < width * height * 4) return []
  const bgra = bitmapIsBgra()

  type Bucket = { count: number; r: number; g: number; b: number }
  const buckets = new Map<number, Bucket>()
  for (let i = 0; i < width * height; i += 1) {
    const p = i * 4
    const alpha = bitmap[p + 3]
    if (alpha < 128) continue
    const r = bgra ? bitmap[p + 2] : bitmap[p]
    const g = bitmap[p + 1]
    const b = bgra ? bitmap[p] : bitmap[p + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const bucket = buckets.get(key)
    if (bucket) { bucket.count += 1; bucket.r += r; bucket.g += g; bucket.b += b }
    else buckets.set(key, { count: 1, r, g, b })
  }
  if (buckets.size === 0) return []

  const candidates = [...buckets.values()]
    .map((b) => ({ count: b.count, r: b.r / b.count, g: b.g / b.count, b: b.b / b.count }))
    .sort((a, b) => b.count - a.count)

  const picked: Array<{ r: number; g: number; b: number }> = []
  for (const candidate of candidates) {
    if (picked.length >= 8) break
    const tooClose = picked.some((c) => {
      const dr = c.r - candidate.r
      const dg = c.g - candidate.g
      const db = c.b - candidate.b
      return Math.sqrt(dr * dr + dg * dg + db * db) < 48
    })
    if (!tooClose) picked.push(candidate)
  }
  return picked.map((c) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`)
}

/* ────────────────────────── 对外入口 ────────────────────────── */

function detailsKey(material: Material): string {
  return `${material.id}|${material.size}|${material.mtimeMs ?? 0}|${material.relPath}`
}

const cache = new Map<string, Promise<MaterialDetails>>()

export function getMaterialDetails(material: Material, absPath: string | null): Promise<MaterialDetails> {
  const key = detailsKey(material)
  const cached = cache.get(key)
  if (cached) return cached
  const request = buildMaterialDetails(material, absPath).catch(() => ({
    metadata: { format: formatLabel(material.name) },
    palette: [],
  }))
  cache.set(key, request)
  if (cache.size > 64) cache.delete(cache.keys().next().value as string)
  return request
}

async function buildMaterialDetails(material: Material, absPath: string | null): Promise<MaterialDetails> {
  const details: MaterialDetails = {
    metadata: { format: formatLabel(material.name) },
    palette: [],
  }
  if (!absPath) return details

  const exists = await fsp.stat(absPath).catch(() => null)
  if (!exists) return details

  const probe = await probeWithFfprobe(absPath)
  if (probe) {
    details.metadata = { ...details.metadata, ...mapProbe(material.kind, probe, material.name) }
  } else if (material.kind === 'image') {
    details.metadata = { ...details.metadata, ...(await imageFallback(absPath).catch(() => ({}))) }
  }

  if (material.kind === 'video' || material.kind === 'audio') {
    const fastStart = material.kind === 'video' ? mp4FastStart(absPath) : undefined
    if (fastStart !== undefined) details.metadata.streamable = fastStart
  }

  if (material.kind === 'image') {
    try { details.palette = extractPalette(absPath) } catch { details.palette = [] }
  }

  return details
}
