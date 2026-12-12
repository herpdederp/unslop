export default {
  test: {
    include: ["**/*.{test,spec}.?(c|m)[jt]s?(x)", "**/__tests__/**/*.?(c|m)[jt]s?(x)"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.stryker-tmp/**"],
    allowOnly: false,
    passWithNoTests: false,
    isolate: true,
    pool: "forks",
    maxWorkers: 2,
    retry: 0,
    bail: 0,
    update: false,
    silent: true,
  },
};
