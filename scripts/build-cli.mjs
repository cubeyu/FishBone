import { chmod, readFile, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
// Standalone Node entry, outside app.asar. Do not enable Electron's runAsNode fuse.
await build({
  root, configFile: false, publicDir: false,
  define: { __FB_VERSION__: JSON.stringify(version) },
  build: {
    target: 'node18', outDir: 'dist/bin', emptyOutDir: false, minify: false,
    lib: { entry: 'src/cli/fb.ts', formats: ['cjs'], fileName: () => 'fishbone' },
    rollupOptions: {
      external: id => id.startsWith('node:') || builtinModules.includes(id),
      output: { banner: '#!/usr/bin/env node', inlineDynamicImports: true },
    },
  },
})
await chmod(new URL('../dist/bin/fishbone', import.meta.url), 0o755)
// Pre-upgrade symlinks and Windows launchers still point to bin/fb.
const alias = new URL('../dist/bin/fb', import.meta.url)
await writeFile(alias, "#!/usr/bin/env node\nrequire('./fishbone')\n")
await chmod(alias, 0o755)
