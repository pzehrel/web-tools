import type { LoadedLottieProject, LottieAsset, LottieDocument, LottieLayer, ResolvedImageAsset } from './types'

import { unzipSync } from 'fflate'
import { detectAnimatedImage } from './image-animation'

const TRANSPARENT_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  avif: 'image/avif',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
}

interface InputEntry {
  path: string
  bytes: Uint8Array
  blob: Blob
}

interface InputBundle {
  entries: InputEntry[]
  name: string
}

function extensionOf(path: string): string {
  return path.split('.').pop()?.toLowerCase() ?? ''
}

function normalizePath(path: string): string {
  const segments: string[] = []
  for (const segment of path.replaceAll('\\', '/').split('/')) {
    if (!segment || segment === '.')
      continue
    if (segment === '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.join('/')
}

function bytesToBlob(bytes: Uint8Array, type: string): Blob {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  return new Blob([buffer], { type })
}

async function entriesFromFiles(files: File[]): Promise<InputBundle> {
  const single = files.length === 1 && !files[0].webkitRelativePath ? files[0] : null
  if (single && /\.json$/i.test(single.name)) {
    const bytes = new Uint8Array(await single.arrayBuffer())
    return {
      entries: [{ path: 'data.json', bytes, blob: single }],
      name: single.name.replace(/\.json$/i, '') || 'lottie',
    }
  }

  if (single && /\.zip$/i.test(single.name)) {
    const entries = unzipSync(new Uint8Array(await single.arrayBuffer()))
    return {
      entries: Object.entries(entries)
        .filter(([path]) => !path.endsWith('/') && !path.startsWith('__MACOSX/'))
        .map(([path, bytes]) => {
          const ext = extensionOf(path)
          const type = ext === 'json' ? 'application/json' : (IMAGE_MIME_BY_EXT[ext] ?? 'application/octet-stream')
          return { path: normalizePath(path), bytes, blob: bytesToBlob(bytes, type) }
        }),
      name: single.name.replace(/\.zip$/i, ''),
    }
  }

  if (files.length === 0 || files.some(file => !file.webkitRelativePath))
    throw new Error('请选择一个 JSON 或 ZIP 文件，或包含 data.json 的目录')

  const rootName = normalizePath(files[0]?.webkitRelativePath ?? '').split('/')[0] || 'lottie'
  return {
    entries: await Promise.all(files.map(async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer())
      return { path: normalizePath(file.webkitRelativePath), bytes, blob: file }
    })),
    name: rootName,
  }
}

function isLottieDocument(value: unknown): value is LottieDocument {
  if (!value || typeof value !== 'object')
    return false
  const candidate = value as Partial<LottieDocument>
  return Array.isArray(candidate.layers)
    && typeof candidate.w === 'number'
    && typeof candidate.h === 'number'
    && typeof candidate.fr === 'number'
    && typeof candidate.ip === 'number'
    && typeof candidate.op === 'number'
}

function findAnimation(entries: InputEntry[]): { animation: LottieDocument, path: string, bytes: number } {
  const dataEntries = entries.filter(entry => entry.path.split('/').pop()?.toLowerCase() === 'data.json')
  if (dataEntries.length === 0)
    throw new Error('没有找到 data.json。请选择完整的 Lottie 目录或 ZIP。')
  if (dataEntries.length > 1)
    throw new Error('发现多个 data.json，请只导入一个 Lottie 资源目录。')

  const entry = dataEntries[0]
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(entry.bytes))
    if (isLottieDocument(parsed))
      return { animation: parsed, path: entry.path, bytes: entry.bytes.byteLength }
  }
  catch {
    throw new Error('无法解析 Lottie 文件，请检查 JSON 格式。')
  }
  throw new Error('文件不是有效的 Lottie 动画数据。')
}

function entryLookup(entries: InputEntry[]): Map<string, InputEntry> {
  return new Map(entries.map(entry => [normalizePath(entry.path), entry]))
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl)
  if (!response.ok)
    throw new Error('内嵌图片解码失败')
  return response.blob()
}

export function isPreviewImageAsset(asset: LottieAsset): boolean {
  return !asset.layers
    && (!asset.t || asset.t === 'seq')
    && typeof asset.p === 'string'
    && typeof asset.w === 'number'
    && typeof asset.h === 'number'
}

export function collectReferencedAssetIds(animation: LottieDocument): Set<string> {
  const assetsById = new Map((animation.assets ?? []).map(asset => [asset.id, asset]))
  const referenced = new Set<string>()

  function visitLayers(layers: LottieLayer[] | undefined): void {
    for (const layer of layers ?? []) {
      if (!layer.refId || referenced.has(layer.refId))
        continue
      referenced.add(layer.refId)
      visitLayers(assetsById.get(layer.refId)?.layers)
    }
  }

  visitLayers(animation.layers)
  return referenced
}

export function resolveImageAssetsForPreview(animation: LottieDocument, images: Map<string, ResolvedImageAsset>): LottieDocument {
  const previewAnimation = structuredClone(animation)
  for (const asset of previewAnimation.assets ?? []) {
    const image = images.get(asset.id)
    if (!isPreviewImageAsset(asset))
      continue
    // Render missing images locally while retaining source references for archives.
    // 仅预览用透明像素替代缺失图片，归档仍保留原始资源引用。
    asset.u = ''
    asset.p = image?.url ?? TRANSPARENT_IMAGE
    asset.e = 1
  }
  return previewAnimation
}

export function createPreviewAnimation(project: LoadedLottieProject): LottieDocument {
  return resolveImageAssetsForPreview(project.animation, project.images)
}

export function disposeProject(project: LoadedLottieProject | null): void {
  if (!project)
    return
  for (const image of project.images.values())
    URL.revokeObjectURL(image.url)
}

async function validateImage(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob)
  try {
    await new Promise<void>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('图片解码失败'))
      image.src = url
    })
  }
  finally {
    URL.revokeObjectURL(url)
  }
}

export async function loadLottieProject(files: File[]): Promise<LoadedLottieProject> {
  const bundle = await entriesFromFiles(files)
  const { animation, path: animationPath, bytes: jsonBytes } = findAnimation(bundle.entries)
  const animationDirectory = animationPath.includes('/') ? animationPath.slice(0, animationPath.lastIndexOf('/') + 1) : ''
  const lookup = entryLookup(bundle.entries)
  const referencedAssetIds = collectReferencedAssetIds(animation)
  const images = new Map<string, ResolvedImageAsset>()
  const warnings: string[] = []
  let sourceBytes = jsonBytes

  for (const asset of animation.assets ?? []) {
    if (!referencedAssetIds.has(asset.id))
      continue
    if (!isPreviewImageAsset(asset))
      continue

    try {
      let blob: Blob | null = null
      let sourceName = asset.p!
      if (asset.p!.startsWith('data:')) {
        blob = await dataUrlToBlob(asset.p!)
      }
      else if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(`${asset.u ?? ''}${asset.p!}`)) {
        warnings.push(`远程图片 ${asset.p} 不会自动下载`)
      }
      else {
        const path = normalizePath(`${asset.u ?? ''}${asset.p ?? ''}`)
        const entry = lookup.get(normalizePath(`${animationDirectory}${path}`))
        if (entry) {
          blob = entry.blob
          sourceName = path
        }
      }

      if (!blob) {
        warnings.push(`缺少图片素材：${asset.u ?? ''}${asset.p ?? ''}`)
        continue
      }
      // Decode before exposing a URL so unreadable files become recoverable warnings.
      // 先解码再交给预览，损坏素材会显示可恢复的警告。
      let readable = true
      try {
        await validateImage(blob)
      }
      catch {
        readable = false
        warnings.push(`无法读取图片素材：${asset.p}`)
      }
      const isAnimated = await detectAnimatedImage(blob, sourceName)
      const url = readable ? URL.createObjectURL(blob) : TRANSPARENT_IMAGE
      images.set(asset.id, { assetId: asset.id, asset, blob, isAnimated, url, sourceName })
      sourceBytes += blob.size
    }
    catch {
      warnings.push(`无法读取图片素材：${asset.p}`)
    }
  }

  return { name: bundle.name, animation, images, warnings, sourceBytes }
}
