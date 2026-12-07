import { createHash } from 'node:crypto'
import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

function offlineBuild(): Plugin {
  let dir = ''
  return {
    name: 'offline-build',
    apply: 'build',
    configResolved(config) { dir = resolve(config.root, config.build.outDir) },
    async closeBundle() {
      await rename(resolve(dir, 'index.vite.html'), resolve(dir, 'index.html'))
      const files = (await readdir(dir, { recursive: true, withFileTypes: true }))
        .filter(entry => entry.isFile() && entry.name !== 'sw.js')
        .map(entry => resolve(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll('\\', '/'))
        .sort()
      const hash = createHash('sha256')
      const template = await readFile(new URL('./src/sw.js', import.meta.url), 'utf8')
      hash.update(template)
      for (const file of files) hash.update(file).update(await readFile(resolve(dir, file)))
      const version = hash.digest('hex').slice(0, 16)
      await writeFile(resolve(dir, 'sw.js'), template.replace('__VERSION__', version).replace('__ASSETS__', JSON.stringify(files)))
    },
  }
}

function devEntry(): Plugin {
  return {
    name: 'dev-entry',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        if (request.url?.split('?')[0] === '/') {
          request.url = '/index.vite.html' + request.url.slice(1)
        }
        next()
      })
    },
  }
}

export default defineConfig({
  base: process.env.PAGES_BASE || '/',
  build: { rollupOptions: { input: fileURLToPath(new URL('./index.vite.html', import.meta.url)) } },
  plugins: [react(), devEntry(), offlineBuild()],
})
