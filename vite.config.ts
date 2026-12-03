import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(() => {
  const certKey = fileURLToPath(new URL('./server/certs/key.pem', import.meta.url))
  const certFile = fileURLToPath(new URL('./server/certs/cert.pem', import.meta.url))
  const https =
    existsSync(certKey) && existsSync(certFile)
      ? { key: readFileSync(certKey), cert: readFileSync(certFile) }
      : undefined

  const aiProxyTarget = process.env.VITE_AI_PROXY_TARGET || 'http://127.0.0.1:8790'
  /** Cloudflare Pages：去掉 10MB+ 满分音效，避免部署 internal error */
  const lightAssets = Boolean(process.env.CF_PAGES || process.env.CLOUDFLARE_PAGES || process.env.VITE_LIGHT_ASSETS)

  const aiProxy = {
    target: aiProxyTarget,
    changeOrigin: true,
    // 出题要等模型把整段回复流完。套接字空闲超时会把这条长连接掐断，页面上就是连接失败。
    timeout: 900_000,
    proxyTimeout: 900_000,
    configure(proxy: { on: (event: string, handler: (...args: never[]) => void) => void }) {
      proxy.on('proxyReq', ((proxyReq: { setTimeout: (ms: number) => void }) => {
        proxyReq.setTimeout(0)
      }) as never)
      proxy.on('proxyRes', ((proxyRes: { socket?: { setTimeout: (ms: number) => void } }) => {
        proxyRes.socket?.setTimeout(0)
      }) as never)
    },
  }
  const serverCommon = {
    port: 5174,
    strictPort: true,
    host: true,
    allowedHosts: true,
    https,
    proxy: {
      '/api': aiProxy,
      '/auth': aiProxy,
      '/admin': aiProxy,
      '/health': aiProxy,
      '/status': aiProxy,
      '/v1': aiProxy,
    },
  }

  return {
    plugins: [vue()],
    server: serverCommon,
    preview: serverCommon,
    resolve: {
      alias: [
        ...(lightAssets
          ? [
              {
                find: '@/utils/app/qb-perfect-sound',
                replacement: fileURLToPath(
                  new URL('./src/utils/app/qb-perfect-sound.lite.ts', import.meta.url),
                ),
              },
            ]
          : []),
        {
          find: '@',
          replacement: fileURLToPath(new URL('./src', import.meta.url)),
        },
      ],
    },
    build: {
      chunkSizeWarningLimit: 3500,
      // CF Pages 构建内存紧，gzip 统计大资源容易把进程打死
      reportCompressedSize: !lightAssets,
      sourcemap: false,
      rollupOptions: {
        onwarn(warning, warn) {
          const msg = String(warning?.message ?? '')
          if (msg.includes('annotation that Rollup cannot interpret')) return
          if (warning?.code === 'INVALID_ANNOTATION') return
          warn(warning)
        },
      },
    },
  }
})
