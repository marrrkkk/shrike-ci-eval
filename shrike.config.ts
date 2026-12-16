import type { ShrikeConfig } from "getshrike/config";

/** Shrike configuration. See schemas/config.schema.json. */
const config: Partial<ShrikeConfig> = {
  entryPolicy: "local",
  testEntries: true,
  includeGenerated: false,
  batchPolicy: { maxSymbols: 250, maxFiles: 100, maxLiveGraphPercent: 5, allowOversized: false },
  checks: [
    { name: "typecheck", command: "pnpm run typecheck", timeoutMs: 180000 },
  ],
};

export default config;
