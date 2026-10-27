module.exports = {
  root: true,
  env: { node: true, es2022: true, jest: true },
  parser: '@typescript-eslint/parser',
  parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended', 'prettier'],
  ignorePatterns: ['dist/', 'node_modules/'],
  overrides: [
    {
      // Existing dynamic HTTP/resource contracts migrate with their owning B1 tasks.
      // Keep this debt visible without weakening checks for the new foundation APIs.
      files: [
        'src/modules/@shared/application/middleware/authUser.middleware.ts',
        'src/modules/@shared/application/middleware/request.middleware.ts',
        'src/modules/@shared/application/services/contextual-authorization.service.ts',
        'src/modules/@shared/application/services/policies.service.ts',
        'src/modules/@shared/infraestructure/http/http.interface.ts',
        'src/modules/@shared/test/middleware/authUser.middleware.spec.ts',
        'src/modules/@shared/test/middleware/request.middleware.spec.ts',
      ],
      rules: { '@typescript-eslint/no-explicit-any': 'warn' },
    },
  ],
  rules: {
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],
  },
};
