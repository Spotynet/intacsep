import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const APK_MIME = 'application/vnd.android.package-archive'

const apkDownloadHeaders = () => {
  const apply = (req, res, next) => {
    const path = (req.url || '').split('?')[0]
    if (path.endsWith('.apk')) {
      res.setHeader('Content-Type', APK_MIME)
      res.setHeader('Content-Disposition', 'attachment; filename="intacsep-ble-reader.apk"')
      res.setHeader('X-Content-Type-Options', 'nosniff')
    }
    next()
  }
  return {
    name: 'apk-download-headers',
    configureServer(server) {
      server.middlewares.use(apply)
    },
    configurePreviewServer(server) {
      server.middlewares.use(apply)
    },
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), apkDownloadHeaders()],
  build: {
    // Enable minification
    minify: 'terser',
    // Enable source maps for production debugging
    sourcemap: false,
    // Optimize chunk size
    chunkSizeWarningLimit: 1000,
    // Enable tree shaking
    target: 'es2015',
    rollupOptions: {
      output: {
        // Minimal chunk splitting to avoid initialization issues
        manualChunks: (id) => {
          // Only split React core libraries
          if (id.includes('react') || id.includes('react-dom')) {
            return 'react-vendor'
          }
          // Keep everything else in main bundle
        },
        // Optimize asset names
        assetFileNames: (assetInfo) => {
          const info = assetInfo.name.split('.')
          const ext = info[info.length - 1]
          if (/\.(css)$/.test(assetInfo.name)) {
            return `assets/css/[name]-[hash].${ext}`
          }
          if (/\.(png|jpe?g|svg|gif|tiff|bmp|ico)$/i.test(assetInfo.name)) {
            return `assets/images/[name]-[hash].${ext}`
          }
          return `assets/[name]-[hash].${ext}`
        },
        chunkFileNames: 'assets/js/[name]-[hash].js',
        entryFileNames: 'assets/js/[name]-[hash].js',
      },
    },
    // Enable terser optimizations
    terserOptions: {
      compress: {
        drop_console: true,
        drop_debugger: true,
        pure_funcs: ['console.log', 'console.info', 'console.debug', 'console.warn'],
      },
      mangle: {
        safari10: true,
      },
    },
  },
  // Optimize dependencies
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-router-dom',
      '@mui/material',
      '@mui/icons-material',
      '@emotion/react',
      '@emotion/styled',
      'recharts',
      'axios',
      'xlsx',
      'jspdf',
      'jspdf-autotable',
    ],
    exclude: [
      // Exclude large libraries that are not needed in dev
    ],
  },
  // Enable CSS code splitting
  cssCodeSplit: true,
  // Disable source maps in development for faster builds
  esbuild: {
    drop: ['console', 'debugger'],
  },
  // Development server optimizations
  server: {
    host: true,
    port: 3001,
    allowedHosts: true, // allow everything
  hmr: {
    overlay: false,
  },
},
  // Preview server optimizations
  preview: {
    port: 4173,
    host: true,
  },
}))
