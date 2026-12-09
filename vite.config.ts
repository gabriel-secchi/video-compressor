import { copyFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'
import { defineConfig, type Plugin } from 'vite'

// O core multithread do FFmpeg.wasm (@ffmpeg/core-mt) vai empacotado na
// extensão: nada de CDN/código remoto em runtime (exigência do MV3).
// Os arquivos são copiados de node_modules para dist/ffmpeg-core no build,
// nos mesmos caminhos que src/main.ts carrega via chrome.runtime.getURL.
function copyFfmpegCoreMt(): Plugin {
    return {
        name: 'copy-ffmpeg-core-mt',
        closeBundle() {
            const sourceDir = resolve(__dirname, 'node_modules/@ffmpeg/core-mt/dist/umd')
            const targetDir = resolve(__dirname, 'dist/ffmpeg-core')
            mkdirSync(targetDir, { recursive: true })
            for (const file of ['ffmpeg-core.js', 'ffmpeg-core.wasm', 'ffmpeg-core.worker.js']) {
                copyFileSync(resolve(sourceDir, file), resolve(targetDir, file))
            }
        }
    }
}

export default defineConfig({
    plugins: [copyFfmpegCoreMt()],
    build: {
        rollupOptions: {
            input: {
                popup: resolve(__dirname, 'src/popup.html'),
                background: resolve(__dirname, 'src/background.js')
            },
            output: {
                entryFileNames: 'assets/[name].js',
                chunkFileNames: 'assets/[name].js',
                assetFileNames: 'assets/[name].[ext]'
            }
        },
        outDir: 'dist',
        emptyOutDir: true
    }
})
