/**
 * Study Studio — the CLIENT-SAFE barrel (epic #87). The main `@senu/core` barrel
 * (`index.ts`) transitively imports `node:crypto` (via `tokens.ts`, `crypto.ts`,
 * and the studio `gameRuntime.ts` server helpers), which a browser/client bundle
 * cannot resolve. This subpath re-exports ONLY the pure, IO-free studio surface a
 * client builder needs — the spec types + validator, the template registry, and
 * the pre-flight gate — none of which import `node:crypto`. The server-only
 * runtime (`gameRuntime.ts`: `assignArm`, `buildCompletionBody`, …) is
 * deliberately NOT re-exported here; it stays behind the main barrel.
 *
 * Imported as `@senu/core/studio` (see this package's `exports` map).
 */

export * from "./studySpec.js";
export * from "./templates.js";
export * from "./gameValidator.js";
// Counter-Intuition Battery (epic #98): the PURE, crypto-free battery surface a
// client builder needs — the spec types + validator (`battery.ts`), and the
// battery pre-flight gate + the exported `requiredBatterySampleSize` helper
// (`batteryValidator.ts`). NEITHER imports `node:crypto` (the server-only battery
// RUNTIME, `batteryRuntime.ts` — `assignBatteryItemArm`, `signCompletion`, … —
// stays behind the main barrel, exactly like `gameRuntime.ts`).
export * from "./battery.js";
export * from "./batteryValidator.js";
