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
      colors: {
        muted: 'var(--muted, #9ca0a8)',
        soft: 'var(--soft, #8a92a3)',
        faint: 'var(--faint, #8b919d)',
        focus: 'var(--focus, #8fc4ff)',
      },
    },
  },
  plugins: [],
};
