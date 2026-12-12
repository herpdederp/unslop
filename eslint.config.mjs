import tseslint from "typescript-eslint";
export default [
  { ignores: ["dist/**", "node_modules/**", ".work/**"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-empty": "error",
      "no-constant-condition": "error",
      "no-debugger": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
];
