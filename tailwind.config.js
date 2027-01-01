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
      fontFamily: {
        sans: ['var(--font-sans)'],
        display: ['var(--font-display)'],
        mono: ['var(--font-mono)'],
      },
      colors: {
        dt: {
          bg: 'rgb(var(--dt-bg-rgb) / <alpha-value>)',
          'bg-elevated': 'rgb(var(--dt-bg-elevated-rgb) / <alpha-value>)',
          surface: 'rgb(var(--dt-surface-rgb) / <alpha-value>)',
          'surface-raised': 'rgb(var(--dt-surface-raised-rgb) / <alpha-value>)',
          text: 'rgb(var(--dt-text-rgb) / <alpha-value>)',
          'text-secondary': 'rgb(var(--dt-text-secondary-rgb) / <alpha-value>)',
          'text-muted': 'rgb(var(--dt-text-muted-rgb) / <alpha-value>)',
          'text-soft': 'rgb(var(--dt-text-soft-rgb) / <alpha-value>)',
          'text-faint': 'rgb(var(--dt-text-faint-rgb) / <alpha-value>)',
          accent: 'rgb(var(--dt-accent-rgb) / <alpha-value>)',
          'accent-strong': 'rgb(var(--dt-accent-strong-rgb) / <alpha-value>)',
          'accent-ink': 'rgb(var(--dt-accent-ink-rgb) / <alpha-value>)',
          success: 'rgb(var(--dt-success-rgb) / <alpha-value>)',
          'success-text': 'rgb(var(--dt-success-text-rgb) / <alpha-value>)',
          warning: 'rgb(var(--dt-warning-rgb) / <alpha-value>)',
          'warning-text': 'rgb(var(--dt-warning-text-rgb) / <alpha-value>)',
          danger: 'rgb(var(--dt-danger-rgb) / <alpha-value>)',
          'danger-text': 'rgb(var(--dt-danger-text-rgb) / <alpha-value>)',
          'danger-strong': 'rgb(var(--dt-danger-strong-rgb) / <alpha-value>)',
          ai: 'rgb(var(--dt-ai-rgb) / <alpha-value>)',
          'ai-text': 'rgb(var(--dt-ai-text-rgb) / <alpha-value>)',
        },
      },
      borderRadius: {
        'dt-xs': 'var(--dt-radius-xs)',
        'dt-sm': 'var(--dt-radius-sm)',
        'dt-md': 'var(--dt-radius-md)',
        'dt-lg': 'var(--dt-radius-lg)',
        'dt-xl': 'var(--dt-radius-xl)',
        'dt-pill': 'var(--dt-radius-pill)',
      },
    },
  },
  plugins: [],
};
