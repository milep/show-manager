import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: path.resolve(import.meta.dirname),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, "../dist/web"),
    emptyOutDir: true,
    target: "chrome106",
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        photoframe: path.resolve(import.meta.dirname, "photoframe/index.html"),
      },
    },
  },
  server: {
    port: 5173,
  },
});
