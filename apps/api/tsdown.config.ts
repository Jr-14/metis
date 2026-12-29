import { defineConfig } from "tsdown";

export default defineConfig({
  // This workspace package exports TypeScript sources, including extensionless imports.
  deps: { alwaysBundle: ["@metis/contracts"] },
});
