import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Dates, numbers and prices follow the reader's language: pass the active locale (useI18n).
const localeFormat = [
  {
    selector: "CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/][arguments.length=0]",
    message: "Pass the active locale from useI18n().",
  },
  {
    selector: "NewExpression[callee.object.name='Intl'][arguments.0.type='Literal']",
    message: "Pass the active locale from useI18n() instead of a fixed one.",
  },
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  { rules: { "no-restricted-syntax": ["error", ...localeFormat] } },
  {
    // Tests pin formats with fixed locales.
    files: ["tests/**", "e2e/**"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // Keep compiler diagnostics visible while the existing React code is migrated.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
    },
  },
  {
    // User-facing text goes through the translation catalog (lib/i18n), not JSX literals.
    files: ["app/**/*.tsx", "components/**/*.tsx", "contexts/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXText[value=/[A-Za-z]/]",
          message: "Put user-facing text in the translation catalog and render it with t().",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Playwright output (see playwright.config.ts).
    "playwright-report/**",
    "test-results/**",
  ]),
]);

export default eslintConfig;
