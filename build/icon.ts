// Draws the app icon from the scene in icon.glsl: icon.icns for macOS, icon.png for Linux, Windows and development.
// Usage: pnpm icon. Without a graphics card, it takes a few minutes. `pnpm icon draft` is quicker and grainy.
import { readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { launch } from '../test/browser.ts'

const dir = import.meta.dirname
const scene = readFileSync(path.join(dir, 'icon.glsl'), 'utf8')
const SAMPLES = process.argv[2] === 'draft' ? 8 : 128

const browser = await launch()

/** Draws the scene and returns it in several sizes, as PNG. */
async function draw(size: number, small: number, samples: number, sizes: number[]): Promise<Map<number, Buffer>> {
  const page = await browser.newPage()
  const urls = await page.evaluate(({ scene, size, small, samples, sizes }) => {
    const TILE = 256, STEP = 4
    const canvas = (n: number) => Object.assign(document.createElement('canvas'), { width: n, height: n })
    const gl = canvas(TILE).getContext('webgl2')
    if (!gl?.getExtension('EXT_color_buffer_float')) throw new Error('This browser cannot draw the icon')
    const program = gl.createProgram()
    for (const [type, source] of [
      [gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(vec2(gl_VertexID % 2, gl_VertexID / 2) * 4. - 1., 0, 1); }'],
      [gl.FRAGMENT_SHADER, scene],
    ] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'The scene has a mistake')
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'The scene has a mistake')
    gl.useProgram(program)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, TILE, TILE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0)
    gl.viewport(0, 0, TILE, TILE)
    const at = (name: string) => gl.getUniformLocation(program, name)
    gl.uniform1f(at('size'), size)
    gl.uniform1f(at('small'), small)
    gl.uniform1i(at('count'), STEP)

    const whole = canvas(size), image = new ImageData(size, size)
    const part = new Float32Array(TILE * TILE * 4), sum = new Float32Array(part.length)
    // Very bright colours get closer to white instead of being cut off.
    const shown = (v: number) => 255 * (v < .7 ? v : .7 + .3 * (1 - Math.exp(-(v - .7) / .3))) ** (1 / 2.2)
    for (let y = 0; y < size; y += TILE) for (let x = 0; x < size; x += TILE) {
      sum.fill(0)
      gl.uniform2f(at('corner'), x, y)
      for (let first = 0; first < samples; first += STEP) {
        gl.uniform1i(at('first'), first)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.readPixels(0, 0, TILE, TILE, gl.RGBA, gl.FLOAT, part)
        for (let i = 0; i < part.length; i++) sum[i] += part[i]
      }
      for (let i = 0; i < TILE * TILE; i++) {
        const to = ((size - 1 - y - Math.floor(i / TILE)) * size + x + i % TILE) * 4, alpha = sum[i * 4 + 3]
        for (let c = 0; c < 3; c++) image.data[to + c] = alpha ? shown(sum[i * 4 + c] / alpha) : 0
        image.data[to + 3] = alpha / samples * 255
      }
    }
    whole.getContext('2d')!.putImageData(image, 0, 0)

    // Halving the picture again and again gives each pixel the average of those it covers.
    const out: Record<number, string> = {}
    for (let now = whole; ; ) {
      if (sizes.includes(now.width)) out[now.width] = now.toDataURL()
      if (now.width <= Math.min(...sizes)) return out
      const half = canvas(now.width / 2)
      half.getContext('2d')!.drawImage(now, 0, 0, half.width, half.width)
      now = half
    }
  }, { scene, size, small, samples, sizes })
  await page.close()
  return new Map(Object.entries(urls).map(([n, url]) => [Number(n), Buffer.from(url.split(',')[1], 'base64')]))
}

const pictures = new Map([
  ...await draw(256, 2, SAMPLES / 2, [16]),
  ...await draw(256, 1, SAMPLES / 2, [32]),
  ...await draw(1024, 0, SAMPLES, [64, 128, 256, 512, 1024]),
])
await browser.close()

const block = (type: string, data: Buffer) => {
  const head = Buffer.alloc(8)
  head.write(type, 'latin1')
  head.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([head, data])
}
const parts = ([['icp4', 16], ['ic11', 32], ['icp5', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]] as const)
  .map(([type, size]) => block(type, pictures.get(size)!))
writeFileSync(path.join(dir, 'icon.icns'), block('icns', Buffer.concat(parts)))
writeFileSync(path.join(dir, 'icon.png'), pictures.get(1024)!)
