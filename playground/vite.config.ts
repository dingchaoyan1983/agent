import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const gateway = process.env.GATEWAY_URL ?? "http://8.137.95.175:4400";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/workspace": gateway,
      "/sessions": gateway,
      "/oauth": gateway,
      "/mcp": gateway,
    },
  },
});
