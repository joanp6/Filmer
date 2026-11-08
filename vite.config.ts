import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// En desarrollo, /api lo sirve `wrangler dev` (puerto 8787).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": { target: "http://localhost:8787", ws: true },
    },
  },
});
