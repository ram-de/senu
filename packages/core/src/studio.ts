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
// `money.ts` is pure integer-paise math (NO `node:crypto`, no IO) — safe in the
// client builder bundle. The Studio displays ₹ amounts (payout bounds, deal values),
// so it needs `formatPaise`; re-exported here so a client surface formats money the
// SAME way the rest of the app does, never with an ad-hoc divide-by-100.
export * from "./money.js";
// Counter-Intuition Battery (epic #98): the PURE, crypto-free battery surface a
// client builder needs — the spec types + validator (`battery.ts`), and the
// battery pre-flight gate + the exported `requiredBatterySampleSize` helper
// (`batteryValidator.ts`). NEITHER imports `node:crypto` (the server-only battery
// RUNTIME, `batteryRuntime.ts` — `assignBatteryItemArm`, `signCompletion`, … —
// stays behind the main barrel, exactly like `gameRuntime.ts`).
export * from "./battery.js";
export * from "./batteryValidator.js";
// Beat the Clock (epic #111/#115): the PURE, crypto-free Beat-the-Clock surface a
// client builder needs — the spec types + validator (`beatTheClock.ts`) and the
// Beat-the-Clock pre-flight gate + the exported `requiredBeatTheClockSampleSize`
// helper (`beatTheClockValidator.ts`). NEITHER imports `node:crypto` (the
// server-only Beat-the-Clock RUNTIME + payout — `beatTheClockRuntime.ts` /
// `beatTheClockPayout.ts` — stay behind the main barrel, exactly like
// `gameRuntime.ts` and `batteryRuntime.ts`).
export * from "./beatTheClock.js";
export * from "./beatTheClockValidator.js";
// The quality dimensions (the eligibility axes the studio's quality-as-eligibility
// gate authors thresholds over). `quality.ts` is pure types + a store interface —
// no `node:crypto` — so it is safe in the client builder bundle. The store IMPL
// (`@senu/db`) is never pulled in here; only the dimension union + the runtime list.
export {
  QUALITY_DIMENSIONS,
  type QualityDimension,
} from "./quality.js";
