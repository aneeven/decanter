import js from '@eslint/js'
import eslintConfigPrettier from 'eslint-config-prettier'
import importPlugin from 'eslint-plugin-import'
import tseslint from 'typescript-eslint'

export default [
  js.configs.recommended,
  eslintConfigPrettier,
  ...tseslint.configs.recommended,
  importPlugin.flatConfigs.typescript,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'import/no-default-export': 'error',
      'import/no-namespace': 'error',
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
    },
  },
  {
    files: ['*.config.ts', '*.config.js', 'vitest*.ts'],
    rules: { 'import/no-default-export': 'off' },
  },
  { ignores: ['dist/**', 'node_modules/**'] },
]
