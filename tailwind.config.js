/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./index.html",
    "./auth.html",
    "./wrapped/**/*.html",
    "./about/**/*.html",
    "./downloads/**/*.html",
    "./feedback/**/*.html",
    "./src/js/**/*.js",
    "./src/css/**/*.css"
  ],
  theme: {
    extend: {}
  },
  plugins: []
};
