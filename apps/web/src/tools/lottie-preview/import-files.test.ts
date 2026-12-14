import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { createPreviewAnimation, loadLottieProject } from './import-files'

const animation = { fr: 30, h: 180, ip: 0, layers: [], nm: '测试', op: 60, w: 320 }
const json = JSON.stringify(animation)

describe('standalone Lottie JSON', () => {
  const names = ['无忧羊', 'data', 'demo.v2', 'a b', ''].flatMap(stem =>
    ['json', 'JSON', 'JsOn'].map(ext => ({ filename: `${stem}.${ext}`, name: stem || 'lottie' })),
  )

  it.each(names)('loads $filename and removes only the extension', async ({ filename, name }) => {
    const file = new File([json], filename)
    const project = await loadLottieProject([file])
    expect(project).toMatchObject({ name, animation, sourceBytes: file.size, warnings: [] })
  })

  it.each(['{', '{}', 'null', JSON.stringify({ ...animation, layers: {} })])('rejects invalid animation %s', async (text) => {
    await expect(loadLottieProject([new File([text], '无忧羊.json')])).rejects.toThrow(/Lottie/)
  })

  const unsupported = [[], ['demo.txt'], ['json'], ['one.json', 'two.json'], ['data.json', 'dot.png']]
  it.each(unsupported.map(files => ({ files })))('rejects unsupported file selections $files', async ({ files }) => {
    await expect(loadLottieProject(files.map(name => new File([json], name)))).rejects.toThrow()
  })

  it('warns about missing images without changing the source animation', async () => {
    const asset = { id: 'dot', u: 'images/', p: 'dot.png', w: 8, h: 8 }
    const source = { ...animation, assets: [asset], layers: [{ ty: 2, refId: asset.id }] }
    const project = await loadLottieProject([new File([JSON.stringify(source)], '无忧羊.json')])
    expect(project.warnings).toEqual([expect.stringContaining('images/dot.png')])
    expect(createPreviewAnimation(project).assets?.[0].p).toMatch(/^data:image\//)
    expect(project.animation).toEqual(source)
  })
})

describe('packaged Lottie projects', () => {
  function directory(filename: string): File {
    const file = new File([json], filename)
    Object.defineProperty(file, 'webkitRelativePath', { value: `demo/${filename}` })
    return file
  }

  function archive(filename: string): File {
    const zip = zipSync({ [`demo/${filename}`]: strToU8(json) })
    return new File([new Uint8Array(zip)], 'demo.ZIP')
  }

  it('rejects multiple animation entries in a directory or ZIP', async () => {
    const paths = ['a/data.json', 'b/data.json']
    const bytes = zipSync(Object.fromEntries(paths.map(path => [path, strToU8(json)])))
    await expect(loadLottieProject(paths.map(directory))).rejects.toThrow(/多个 data\.json/)
    await expect(loadLottieProject([new File([new Uint8Array(bytes)], 'demo.zip')])).rejects.toThrow(/多个 data\.json/)
  })

  for (const pack of [directory, archive]) {
    it(`requires data.json even in a single-file ${pack.name}`, async () => {
      await expect(loadLottieProject([pack('无忧羊.json')])).rejects.toThrow(/data\.json/)
      await expect(loadLottieProject([pack('data.json')])).resolves.toMatchObject({ name: 'demo', animation })
    })
  }
})
