import type { ShrikeConfig } from "getshrike/config";

const config: Partial<ShrikeConfig> = {
  entryPolicy: "local",
  testEntries: true,
  includeGenerated: false,
  batchPolicy: { maxSymbols: 250, maxFiles: 100, maxLiveGraphPercent: 5, allowOversized: false },
  checks: [
    { name: "typecheck", command: "node node_modules/typescript/bin/tsc --noEmit", timeoutMs: 180000 },
  ],
};

export default config;
