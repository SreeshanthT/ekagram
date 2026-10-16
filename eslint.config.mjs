import tseslint from 'typescript-eslint'
import eslintConfigPrettier from 'eslint-config-prettier'
import react from 'eslint-plugin-react'
import reactHooks from 'eslint-plugin-react-hooks'

// Shared lint config for packages/* (and future apps without their own config). ESLint resolves
// the nearest config from the working directory, so apps/desktop keeps using its own
// Electron-specific config.
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/coverage/**',
      'apps/desktop/**',
      'packages/api-client/src/schema.d.ts'
    ]
  },
  tseslint.configs.recommended,
  {
    // Stylistic preference, not correctness - TypeScript infers these reliably (matches apps/desktop).
    rules: { '@typescript-eslint/explicit-function-return-type': 'off' }
  },
  {
    files: ['packages/ui/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}', 'apps/admin/src/**/*.{ts,tsx}'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      ...react.configs['jsx-runtime'].rules,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn'
    }
  },
  {
    // core, ui and sync-client run inside UI bundles; a value import from the contract's main entry
    // would drag zod (and its CSP-unfriendly `new Function` probe) along with it.
    files: [
      'packages/core/src/**/*.ts',
      'packages/ui/src/**/*.{ts,tsx}',
      'packages/sync-client/src/**/*.ts',
      'packages/soundscape/src/**/*.ts',
      'apps/web/src/**/*.{ts,tsx}'
    ],
    ignores: ['**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@ekagram/contract',
              allowTypeImports: true,
              message:
                'Only types may come from @ekagram/contract here; runtime values from @ekagram/contract/constants.'
            }
          ]
        }
      ]
    }
  },
  {
    // ADR 0009: the admin dashboard is its own app, in no other app's or package's bundle (tests included).
    // The core rule, so it doesn't replace the TypeScript one above where both apply.
    files: ['**/*.{ts,tsx,js,mjs}'],
    ignores: ['apps/admin/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@ekagram/admin',
              message: 'The admin dashboard is a separate app (apps/admin): nothing imports it.'
            }
          ],
          patterns: [
            { group: ['@ekagram/admin/*'], message: 'The admin dashboard is a separate app: nothing imports it.' }
          ]
        }
      ]
    }
  },
  eslintConfigPrettier
)
