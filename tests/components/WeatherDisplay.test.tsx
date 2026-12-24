/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WeatherDisplay from '../../components/WeatherDisplay';
import { calculateWetBulb } from '../../lib/utils/wetbulb';
import { formatTemperature, TEMPERATURE_UNIT_KEY } from '../../lib/temperature-units.mjs';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const weather = {
  location: { name: 'Houston', lat: 29.7, lng: -95.3 },
  weather: { temperature: 25, humidity: 50, wetBulb: 18, timestamp: Date.now() },
};
let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
const entries = new Map<string, string>();

beforeEach(() => {
  entries.clear();
  Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
  } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => weather });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  entries.clear();
});

async function renderWeather() {
  await act(async () => root.render(<WeatherDisplay locationName="Houston" lat={29.7} lng={-95.3} />));
}

it('uses saved preference for legacy wet-bulb and air readings without extra API requests', async () => {
  window.localStorage.setItem(TEMPERATURE_UNIT_KEY, 'F');
  await renderWeather();
  const wetBulb = calculateWetBulb(weather.weather.temperature, weather.weather.humidity);
  expect(container.textContent).toContain(formatTemperature(wetBulb, 'F', 2));
  expect(container.textContent).toContain('77.00°F');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const control = container.querySelector<HTMLSelectElement>('select[aria-label="Temperature unit"]');
  expect(control?.value).toBe('F');
  await act(async () => {
    if (!control) throw new Error('Unit control missing');
    control.value = 'C';
    control.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(container.textContent).toContain(formatTemperature(wetBulb, 'C', 2));
  expect(container.textContent).toContain('25.00°C');
  expect(window.localStorage.getItem(TEMPERATURE_UNIT_KEY)).toBe('C');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('synchronizes valid preferences and removal from another tab without refetching', async () => {
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('en-US');
  await renderWeather();
  const control = container.querySelector<HTMLSelectElement>('select[aria-label="Temperature unit"]');
  expect(control?.value).toBe('F');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: TEMPERATURE_UNIT_KEY, newValue: 'C' }));
  });
  expect(control?.value).toBe('C');
  expect(container.textContent).toContain('25.00°C');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated', newValue: 'F' }));
    window.dispatchEvent(new StorageEvent('storage', { key: TEMPERATURE_UNIT_KEY, newValue: 'invalid' }));
  });
  expect(control?.value).toBe('C');
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: TEMPERATURE_UNIT_KEY, newValue: null }));
  });
  expect(control?.value).toBe('F');
  expect(container.textContent).toContain('77.00°F');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('defaults to locale when no preference was saved', async () => {
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('en-US');
  await renderWeather();
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="Temperature unit"]')?.value).toBe('F');
  expect(container.textContent).toContain('77.00°F');
  expect(window.localStorage.getItem(TEMPERATURE_UNIT_KEY)).toBeNull();
});

it('restores locale default after another tab clears saved preferences', async () => {
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('fr-FR');
  entries.set(TEMPERATURE_UNIT_KEY, 'F');
  await renderWeather();
  const control = container.querySelector<HTMLSelectElement>('select[aria-label="Temperature unit"]');
  expect(control?.value).toBe('F');
  entries.clear();
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }));
  });
  expect(control?.value).toBe('C');
  expect(container.textContent).toContain('25.00°C');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
