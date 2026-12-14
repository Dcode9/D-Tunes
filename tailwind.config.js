/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './index.html',
    './auth.html',
    './src/js/**/*.js',
    './wrapped/index.html',
    './about/index.html',
    './downloads/index.html',
  ],
  theme: {
    extend: {
      borderColor: {
        control: 'var(--control-border)',
      },
    },
  },
  plugins: [],
};
