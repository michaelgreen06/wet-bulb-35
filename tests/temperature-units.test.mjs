import assert from "node:assert/strict";
import test from "node:test";
import { formatTemperature, preferredTemperatureUnit, readTemperatureUnit, saveTemperatureUnit } from "../lib/temperature-units.mjs";

test("formats Celsius-source values without changing their source precision", () => {
  assert.equal(formatTemperature(0, "C", 1), "0.0°C");
  assert.equal(formatTemperature(0, "F", 1), "32.0°F");
  assert.equal(formatTemperature(35, "F", 2), "95.00°F");
  assert.equal(formatTemperature(-40, "F", 1), "-40.0°F");
  assert.equal(formatTemperature(-0.001, "C", 1), "0.0°C");
  assert.throws(() => formatTemperature(Infinity, "C", 1), /finite/);
  assert.throws(() => formatTemperature(10, "K", 1), /unit/);
});

test("explicit valid preference wins over locale; absent or invalid preference uses locale", () => {
  assert.equal(preferredTemperatureUnit("en-US", "C"), "C");
  assert.equal(preferredTemperatureUnit("fr-FR", "F"), "F");
  assert.equal(preferredTemperatureUnit("en-US", null), "F");
  assert.equal(preferredTemperatureUnit("en-GB", null), "C");
  assert.equal(preferredTemperatureUnit("es-US", null), "F");
  assert.equal(preferredTemperatureUnit("en-US", "garbage"), "F");
  assert.equal(preferredTemperatureUnit("not a locale", null), "C");
});

test("saving an explicit preference never crashes when storage is blocked", () => {
  const entries = new Map();
  const storage = { setItem: (key, value) => entries.set(key, value) };
  assert.equal(saveTemperatureUnit("F", storage), true);
  assert.equal(entries.get("wetbulb35.temperatureUnit"), "F");
  assert.equal(readTemperatureUnit({ getItem: (key) => entries.get(key) }), "F");
  assert.equal(readTemperatureUnit({ getItem: () => "K" }), null);
  assert.equal(readTemperatureUnit({ getItem: () => { throw new Error("blocked"); } }), null);
  assert.equal(saveTemperatureUnit("K", storage), false);
  assert.equal(saveTemperatureUnit("C", { setItem: () => { throw new Error("blocked"); } }), false);
});
