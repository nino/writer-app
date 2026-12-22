import { execFileSync } from 'child_process'
import type { Configuration } from 'electron-builder'

/** Only Xcode 26 and later can turn the layered icon into what macOS shows with Liquid Glass. */
function canBuildLayeredIcon(): boolean {
  if (process.platform !== 'darwin') return false
  try {
    const out = execFileSync('xcrun', ['actool', '--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return Number(/<key>short-bundle-version<\/key>\s*<string>(\d+)/.exec(out)?.[1]) >= 26
  } catch { return false }
}
const layered = canBuildLayeredIcon()
if (process.platform === 'darwin' && !layered) console.log('Without Xcode 26, the app gets the flat icon instead of the Liquid Glass one.')

const config: Configuration = {
  appId: 'app.foolscap',
  productName: 'Foolscap',
  files: ['dist/index.html', 'dist-electron/**'],
  directories: { output: 'release' },
  // These let the system open such files with the app, and let macOS accept them on the Dock icon.
  fileAssociations: [
    { ext: ['md', 'markdown'], name: 'Markdown document', mimeType: 'text/markdown', role: 'Editor', rank: 'Alternate' },
    { ext: 'txt', name: 'Text document', mimeType: 'text/plain', role: 'Editor', rank: 'Alternate' },
  ],
  mac: {
    category: 'public.app-category.productivity',
    target: ['dmg'],
    icon: layered ? 'build/icon.icon' : 'build/icon.icns',
    extendInfo: {
      // Other apps may have given .md files a type of their own, so the common one is named as well.
      CFBundleDocumentTypes: [{
        CFBundleTypeName: 'Markdown document', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['net.daringfireball.markdown'],
      }],
      UTImportedTypeDeclarations: [{
        UTTypeIdentifier: 'net.daringfireball.markdown', UTTypeDescription: 'Markdown document',
        UTTypeConformsTo: ['public.plain-text'],
        UTTypeTagSpecification: { 'public.filename-extension': ['md', 'markdown'], 'public.mime-type': ['text/markdown'] },
      }],
    },
  },
  linux: { category: 'Office', target: ['AppImage'], icon: 'build/icon.png' },
  win: { target: ['nsis'], icon: 'build/icon.png' },
}
export default config
