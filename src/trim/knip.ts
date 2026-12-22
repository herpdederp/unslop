// Supply the same project and test discovery rules to both snapshots.
export function knipConfig(entries?: string[], production = false, plugins: string[] = []) {
  return {
    ...Object.fromEntries(plugins.map((name) => [name, true])),
    entry: production ? entries?.map((path) => path + "!") : entries,
    project: production
      ? [
          "**/*.{ts,tsx,js,jsx,mts,mjs}!",
          "!**/*.{test,spec}.*!",
          "!**/{__tests__,tests,test}/**!",
          "!vitest.config.mjs!",
        ]
      : ["**/*.{ts,tsx,js,jsx,mts,mjs}", "!vitest.config.mjs"],
    vitest: { entry: ["**/*.{spec,test}.{ts,tsx,js,jsx}", "**/__tests__/**/*.{ts,tsx,js,jsx}"] },
  };
}
