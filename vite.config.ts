import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        // React and the router change far less often than the table, so browsers keep them across releases.
        manualChunks: id => /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:react|react-dom|react-router|scheduler|zustand)[\\/]/.test(id) ? 'react' : undefined
      }
    }
  }
})
