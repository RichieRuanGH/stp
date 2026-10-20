/// <reference types="vite/client" />

// Without this, `import s from './X.module.css'` has no type and `tsc --noEmit` fails with
// TS2307. Vite's client types declare the CSS-module shape; the plan did not mention this
// file, and the first CSS module added to the app is what surfaces the need for it.
