import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
    "./stores/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#06080b",
          900: "#090c11",
          850: "#0c1016",
          800: "#10151d",
          700: "#161d27",
        },
        jade: {
          300: "#6ee7b7",
          400: "#34d399",
          500: "#10b981",
        },
        aqua: {
          400: "#22d3ee",
          500: "#06b6d4",
        },
        gold: {
          400: "#fbbf24",
          500: "#f59e0b",
        },
        camdub: {
          ink: "#0a0e1a",
          panel: "#121a2e",
          raised: "#18223b",
          border: "#2a3555",
          primary: "#19e3c1",
          amber: "#ffb547",
          danger: "#ff5a5f",
          success: "#3ddc97",
        },
      },
      fontFamily: {
        sans: ["var(--font-sans)"],
        khmer: ["var(--font-khmer)"],
        editor: ["var(--editor-font-sans)"],
        editorKhmer: ["var(--editor-font-khmer)"],
      },
      boxShadow: {
        glow: "0 0 0 1px rgba(52,211,153,0.18), 0 20px 60px -20px rgba(16,185,129,0.45)",
        panel: "0 24px 80px -32px rgba(0,0,0,0.85)",
      },
      borderRadius: {
        "4xl": "2rem",
      },
      keyframes: {
        float: {
          "0%, 100%": { transform: "translate3d(0,0,0)" },
          "50%": { transform: "translate3d(0,-14px,0)" },
        },
        rise: {
          from: { opacity: "0", transform: "translateY(14px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        shimmer: {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
        pulseGlow: {
          "0%, 100%": { opacity: "0.55", transform: "scale(1)" },
          "50%": { opacity: "0.9", transform: "scale(1.06)" },
        },
        spinSlow: {
          to: { transform: "rotate(360deg)" },
        },
        wave: {
          "0%, 100%": { transform: "scaleY(0.35)" },
          "50%": { transform: "scaleY(1)" },
        },
        gradientMove: {
          "0%, 100%": { backgroundPosition: "0% 50%" },
          "50%": { backgroundPosition: "100% 50%" },
        },
      },
      animation: {
        float: "float 8s ease-in-out infinite",
        rise: "rise 0.5s cubic-bezier(0.22,1,0.36,1) both",
        shimmer: "shimmer 2.2s linear infinite",
        pulseGlow: "pulseGlow 5s ease-in-out infinite",
        spinSlow: "spinSlow 14s linear infinite",
        wave: "wave 1.1s ease-in-out infinite",
        gradientMove: "gradientMove 8s ease infinite",
      },
    },
  },
  plugins: [],
};

export default config;
