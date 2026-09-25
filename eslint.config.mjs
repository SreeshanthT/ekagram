import tseslint from 'typescript-eslint'
import eslintConfigPrettier from 'eslint-config-prettier'

// Shared lint config for packages/* (and future apps without their own config). ESLint resolves
// the nearest config from the working directory, so apps/desktop keeps using its own
// Electron-specific config.
export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/out/**', 'apps/desktop/**'] },
  tseslint.configs.recommended,
  eslintConfigPrettier
)
