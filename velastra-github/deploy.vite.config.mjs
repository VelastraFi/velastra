import { defineConfig } from "vite";
export default defineConfig({ root: "deploy", server: { host: "127.0.0.1", port: 5195, strictPort: true, fs: { allow: [".."] }, hmr: false } });
