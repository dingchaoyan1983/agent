import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const gateway = "http://127.0.0.1:4400";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/workspace": gateway,
      "/sessions": gateway,
    },
  },
});
