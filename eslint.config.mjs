import tseslint from 'typescript-eslint'
import eslintConfigPrettier from 'eslint-config-prettier'

// Shared lint config for packages/* (and future apps without their own config). ESLint resolves
// the nearest config from the working directory, so apps/desktop keeps using its own
// Electron-specific config.
export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/out/**', 'apps/desktop/**'] },
  tseslint.configs.recommended,
  {
    // @ekagram/core runs inside UI bundles; a value import from the contract's main entry would
    // drag zod (and its CSP-unfriendly `new Function` probe) along with it.
    files: ['packages/core/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@ekagram/contract',
              allowTypeImports: true,
              message: 'core may only import types from @ekagram/contract (values: @ekagram/contract/constants).'
            }
          ]
        }
      ]
    }
  },
  eslintConfigPrettier
)
