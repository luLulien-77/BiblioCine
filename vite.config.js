import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base "./" : l'app fonctionne sous https://pseudo.github.io/bibliocine/
export default defineConfig({
  base: "./",
  plugins: [react()],
});
