import { defineConfig } from "vite";
import { existsSync, readFileSync } from "node:fs";

// Everything the site may do. Nothing can be loaded from, or sent to, anywhere else.
const CSP = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src https://xlayerrpc.okx.com https://api.geckoterminal.com", "base-uri 'none'", "form-action 'none'"];
const HEADERS = {
  "Content-Security-Policy": [...CSP, "frame-ancestors 'none'", "upgrade-insecure-requests"].join("; "),
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};
const PUBLIC = new URL("web/deployment.public.json", import.meta.url);

/** The public build never contains the local test contract: it uses the recorded public deployment, or none at all. */
const release = (test, owner) => ({
  name: "velastra-release", apply: "build", enforce: "pre",
  resolveId: (id) => (id === "./deployment.json" ? "\0deployment" : null),
  load(id) {
    if (id !== "\0deployment") return null;
    // Only for test-browser/wallet.mjs, which builds outside dist/: the local contract, treated as public.
    if (test) return `export default ${JSON.stringify({ ...JSON.parse(readFileSync(new URL("web/deployment.json", import.meta.url), "utf8")), local: false })}`;
    // The owner's own copy: the real contract, served only on this computer. The public build never reads this file.
    if (owner) return `export default ${readFileSync(new URL("web/deployment.private.json", import.meta.url), "utf8")}`;
    const d = existsSync(PUBLIC) ? JSON.parse(readFileSync(PUBLIC, "utf8")) : { local: true, ladder: "0x0000000000000000000000000000000000000000", abi: [] };
    if (existsSync(PUBLIC) && (d.local !== false || !/^0x[0-9a-fA-F]{40}$/.test(d.ladder))) throw new Error("deployment.public.json is not a public deployment");
    return `export default ${JSON.stringify(d)}`;
  },
  transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP.join("; ") }, injectTo: "head-prepend" }],
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "_headers", source: `/*\n${Object.entries(HEADERS).map(([k, v]) => `  ${k}: ${v}`).join("\n")}\n` });
  },
});
export default defineConfig(({ mode }) => ({
  root: "web", plugins: [release(mode === "wallet-test", mode === "private")], build: { outDir: { "wallet-test": "../.wallet-test", private: "../.private" }[mode] ?? "../dist", emptyOutDir: true, modulePreload: { polyfill: false } },
  server: { host: "127.0.0.1", port: 5180, strictPort: true, proxy: { "/rpc": { target: "http://127.0.0.1:8545", rewrite: () => "/" } } },
}));
