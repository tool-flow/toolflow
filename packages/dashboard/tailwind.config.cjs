module.exports = {
  content: ["./index.html", "./src/**/*.{vue,js,ts,jsx,tsx}"],
  theme: {
    extend: {
      boxShadow: {
        neon: "0 0 30px rgba(34, 211, 238, 0.15)"
      }
    }
  },
  daisyui: {
    themes: ["night"]
  },
  plugins: [require("daisyui")]
};
