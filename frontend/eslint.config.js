const { defineConfig, globalIgnores } = require('eslint/config');
const eslint = require('@eslint/js');
const tseslint = require('typescript-eslint');
const angular = require('angular-eslint');

module.exports = defineConfig(
  globalIgnores(['dist/**', 'node_modules/**', '.angular/**']),
  {
    files: ['src/**/*.ts'],
    extends: [eslint.configs.recommended, ...tseslint.configs.recommended, ...angular.configs.tsRecommended],
    processor: angular.processInlineTemplates,
    rules: {
      // Keep legacy change detection visible until each component is verified with OnPush.
      '@angular-eslint/prefer-on-push-component-change-detection': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@angular-eslint/component-selector': [
        'error',
        { type: 'element', prefix: 'app', style: 'kebab-case' },
      ],
      '@angular-eslint/directive-selector': [
        'error',
        { type: 'attribute', prefix: 'app', style: 'camelCase' },
      ],
    },
  },
  {
    // A failed receipt lookup triggers a separate read. An invalid read response
    // is independent of the original 404 and must not expose that HTTP error.
    files: [
      'src/app/features/academic-structure/academic-structure.coordinator.ts',
      'src/app/features/lessons/lessons.coordinator.ts',
      'src/app/features/schedules/schedules.coordinator.ts',
    ],
    rules: { 'preserve-caught-error': 'warn' },
  },
  {
    files: ['src/**/*.html'],
    extends: [...angular.configs.templateRecommended, ...angular.configs.templateAccessibility],
  },
);
