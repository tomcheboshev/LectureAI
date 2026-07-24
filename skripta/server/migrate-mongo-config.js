// migrate-mongo's own config — loaded standalone by the migrate-mongo CLI,
// not through src/index.js, so env vars need their own dotenv load here
// (same pattern as server/scripts/*.mjs).
import "dotenv/config";

// Mirrors src/index.js's own default so `npx migrate-mongo up` against a
// bare local checkout targets the same database the app itself would.
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/Study";

const config = {
  mongodb: {
    url: MONGODB_URI,
    databaseName: undefined, // already encoded in the URI's path segment
    options: {},
  },

  migrationsDir: "migrations",
  changelogCollectionName: "changelog",
  lockCollectionName: "changelog_lock",
  lockTtl: 0,
  migrationFileExtension: ".js",
  useFileHash: false,

  // The whole backend is ESM ("type": "module" in package.json, no
  // require() anywhere) — generated migration files should match.
  moduleSystem: "esm",
};

export default config;
