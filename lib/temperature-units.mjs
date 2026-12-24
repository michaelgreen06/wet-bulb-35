// Weather API and forecast values remain Celsius; only presentation changes units.
export const TEMPERATURE_UNIT_KEY = "wetbulb35.temperatureUnit";

function validUnit(unit) {
  return unit === "C" || unit === "F";
}

export function formatTemperature(celsius, unit, digits = 1) {
  if (!Number.isFinite(celsius)) throw new TypeError("Temperature must be finite");
  if (!validUnit(unit)) throw new TypeError("Invalid temperature unit");
  const value = unit === "F" ? celsius * 9 / 5 + 32 : celsius;
  // Avoid rendering negative zero after rounding a small negative Celsius value.
  const rounded = value.toFixed(digits);
  return `${Number(rounded) === 0 ? (0).toFixed(digits) : rounded}°${unit}`;
}

export function preferredTemperatureUnit(locale, explicit = null) {
  if (validUnit(explicit)) return explicit;
  try {
    return new Intl.Locale(locale).maximize().region === "US" ? "F" : "C";
  } catch {
    return "C";
  }
}

export function readTemperatureUnit(storage) {
  try {
    const unit = storage?.getItem(TEMPERATURE_UNIT_KEY);
    return validUnit(unit) ? unit : null;
  } catch {
    return null;
  }
}

export function saveTemperatureUnit(unit, storage) {
  if (!validUnit(unit)) return false;
  try {
    storage?.setItem(TEMPERATURE_UNIT_KEY, unit);
    return Boolean(storage);
  } catch {
    return false;
  }
}
