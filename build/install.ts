/** Builds the app and installs it on this Mac, in place of the version that is there.
 * Run with `pnpm install-app`. */
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const NAME = 'Foolscap.app'
const root = path.join(import.meta.dirname, '..')

const run = (command: string, ...args: string[]) => { execFileSync(command, args, { cwd: root, stdio: 'inherit' }) }
const read = (command: string, ...args: string[]) => execFileSync(command, args, { cwd: root, encoding: 'utf8' })
function stop(message: string): never {
  console.error(`\n${message}`)
  process.exit(1)
}

if (process.platform !== 'darwin') stop('This installs the app on a Mac. On other systems, `pnpm dist` makes an installer in release/.')

// Only administrators can write to /Applications.
const folders = ['/Applications', path.join(os.homedir(), 'Applications')]
const folder = read('id', '-Gn').trim().split(/\s+/).includes('admin') ? folders[0] : folders[1]
const target = path.join(folder, NAME)

/** The running app would go on as the old version, and starting it again would only bring that to the front. */
function checkQuit() {
  const running = read('ps', '-axww', '-o', 'comm=').split('\n').some(p => folders.some(f => p.startsWith(path.join(f, NAME, 'Contents/MacOS/'))))
  if (running) stop('Foolscap is running. Quit it and try again.')
}

checkQuit()
try {
  run('pnpm', 'install')
  run('pnpm', 'package')
} catch { stop('The build failed, so nothing was installed.') }

const built = path.join(root, 'release', process.arch === 'x64' ? 'mac' : `mac-${process.arch}`, NAME)
if (!fs.existsSync(built)) stop(`The build did not produce ${built}, so nothing was installed.`)
checkQuit()

// The copy is made next to the old version and then takes its place, so that a failure leaves the old one intact.
const fresh = path.join(folder, '.Foolscap-new'), old = path.join(folder, '.Foolscap-old')
const remove = (p: string) => fs.rmSync(p, { recursive: true, force: true })

/** Gives the app its icon once more, in the way the Finder does when you paste one into the Info window.
 * From macOS 26, an app’s own icon is put into a rounded square, but one set like this keeps its shape.
 * It has to come after signing, as `codesign` refuses a bundle that already has one. */
function setIcon(app: string) {
  const script = `function run([image, app]) {
    ObjC.import('AppKit')
    $.NSWorkspace.sharedWorkspace.setIconForFileOptions($.NSImage.alloc.initWithContentsOfFile(image), app, 0)
  }`
  try { read('osascript', '-l', 'JavaScript', '-e', script, path.join(root, 'build/icon.icns'), app) } catch { /* checked below */ }
  // The call reports success even when nothing was set.
  if (!fs.existsSync(path.join(app, 'Icon\r'))) console.warn('The icon could not be set, so macOS may show it in a rounded square.')
}

try {
  fs.mkdirSync(folder, { recursive: true })
  remove(fresh)
  // Unlike Node’s own copying, this keeps everything the signature covers.
  run('ditto', built, fresh)
  setIcon(fresh)
  if (fs.existsSync(target)) {
    remove(old)
    fs.renameSync(target, old)
  }
  try { fs.renameSync(fresh, target) } catch (e) {
    if (fs.existsSync(old)) fs.renameSync(old, target)
    throw e
  }
} catch (e) {
  try { remove(fresh) } catch { /* the first error says more */ }
  stop(`Couldn’t install to ${folder}: ${(e as Error).message}\nIf macOS blocked it, allow your terminal under System Settings → Privacy & Security → App Management and try again.`)
}
try { remove(old) } catch (e) { console.warn(`The old version could not be deleted from ${old}: ${(e as Error).message}`) }

console.log(`\nInstalled ${target} (${read('git', 'log', '-1', '--format=%h, %s').trim()})`)
const other = path.join(folders.find(f => f !== folder)!, NAME)
if (fs.existsSync(other)) console.log(`There is another copy at ${other}, which was not updated.`)
