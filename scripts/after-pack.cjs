const { cpSync, existsSync } = require('node:fs')
const path = require('node:path')

// electron-builder walks production deps and skips nested peerDependencies.
// dsh-app-boot peers like cordis-plugin-group live in node_modules/@deepseek-ai
// but are omitted from the .app; copy the scope over after pack.
module.exports = async function afterPack({ appOutDir, packager, electronPlatformName }) {
  if (electronPlatformName !== 'darwin') return
  const src = path.join(packager.projectDir, 'node_modules', '@deepseek-ai')
  const dest = path.join(
    appOutDir,
    `${packager.appInfo.productFilename}.app`,
    'Contents',
    'Resources',
    'app',
    'node_modules',
    '@deepseek-ai',
  )
  if (!existsSync(src)) throw new Error(`missing ${src}`)
  cpSync(src, dest, { recursive: true })
}
