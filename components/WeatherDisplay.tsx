'use client';

import React, { useEffect, useState } from 'react';
import { format } from 'date-fns';
import type { WeatherLocation } from '../lib/types/weather';
import { calculateWetBulb } from '../lib/utils/wetbulb';
import { formatTemperature, preferredTemperatureUnit, readTemperatureUnit, saveTemperatureUnit, TEMPERATURE_UNIT_KEY } from '../lib/temperature-units.mjs';
import {
  WeatherDataSchema,
  WeatherErrorSchema,
  type WeatherData,
} from '../lib/utils/weather';

type WeatherDisplayProps = WeatherLocation;

export default function WeatherDisplay({ locationName, lat, lng }: WeatherDisplayProps) {
  const [data, setData] = useState<WeatherData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [temperatureUnit, setTemperatureUnit] = useState<'C' | 'F'>('C');

  useEffect(() => {
    let storage: Storage | undefined;
    try { storage = window.localStorage; } catch { /* Private browsing can block storage. */ }
    setTemperatureUnit(preferredTemperatureUnit(navigator.language, readTemperatureUnit(storage)) === 'F' ? 'F' : 'C');
    function onStorage(event: StorageEvent) {
      if (event.key !== TEMPERATURE_UNIT_KEY && event.key !== null) return;
      if (event.newValue !== 'C' && event.newValue !== 'F' && event.newValue !== null) return;
      setTemperatureUnit(event.newValue ?? (preferredTemperatureUnit(navigator.language) === 'F' ? 'F' : 'C'));
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  function changeTemperatureUnit(unit: 'C' | 'F') {
    setTemperatureUnit(unit);
    let storage: Storage | undefined;
    try { storage = window.localStorage; } catch { /* The in-page choice still works. */ }
    saveTemperatureUnit(unit, storage);
  }

  useEffect(() => {
    let isMounted = true;

    async function loadWeather() {
      setIsLoading(true);
      setError(null);

      try {
        const response = await fetch(
          `/api/weather?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
            },
          },
        );

        if (response.status === 204) {
          if (isMounted) {
            setData(null);
          }
          return;
        }

        const payload = await response.json();

        if (!response.ok) {
          const errorResult = WeatherErrorSchema.safeParse(payload);
          throw new Error(errorResult.success ? errorResult.data.error : 'Failed to refresh weather data.');
        }

        if (isMounted) {
          setData(WeatherDataSchema.parse(payload));
        }
      } catch (err) {
        if (isMounted) {
          setError(
            err instanceof Error
              ? err.message
              : 'Failed to refresh weather data.',
          );
          setData(null);
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    loadWeather();

    return () => {
      isMounted = false;
    };
  }, [lat, lng]);

  const wetBulb =
    data == null
      ? null
      : calculateWetBulb(data.weather.temperature, data.weather.humidity);
  const displayLocationName =
    isLoading || data == null ? locationName : data.location.name;

  return (
    <div className="bg-white p-6 rounded-lg shadow-lg max-w-2xl mx-auto">
      <div className="text-center mb-6">
        <h2 className="text-2xl font-bold text-gray-800">{displayLocationName}</h2>
        <p className="text-sm text-gray-600">
          {lat.toFixed(4)}°N, {lng.toFixed(4)}°E
        </p>
      </div>

      <div className="mb-4 flex justify-end">
        <label className="text-sm font-semibold text-gray-700">
          Temperature unit{' '}
          <select aria-label="Temperature unit" className="rounded border border-gray-400 bg-white px-2 py-1"
            value={temperatureUnit} onChange={(event) => changeTemperatureUnit(event.target.value as 'C' | 'F')}>
            <option value="C">°C</option><option value="F">°F</option>
          </select>
        </label>
      </div>
      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4">
          <div className="bg-blue-50 p-4 rounded-lg">
            <h3 className="text-lg font-semibold text-blue-800 mb-2">
              Wet Bulb Temperature
            </h3>
            <p className="text-3xl font-bold text-blue-600">
              {isLoading || wetBulb == null ? '--' : formatTemperature(wetBulb, temperatureUnit, 2)}
            </p>
          </div>

          <div className="bg-gray-50 p-4 rounded-lg">
            <h3 className="text-lg font-semibold text-gray-800 mb-2">
              Air Temperature
            </h3>
            <p className="text-3xl font-bold text-gray-600">
              {isLoading || data == null
                ? '--'
                : formatTemperature(data.weather.temperature, temperatureUnit, 2)}
            </p>
          </div>

          <div className="bg-gray-50 p-4 rounded-lg">
            <h3 className="text-lg font-semibold text-gray-800 mb-2">
              Relative Humidity
            </h3>
            <p className="text-3xl font-bold text-gray-600">
              {isLoading || data == null
                ? '--'
                : `${data.weather.humidity.toFixed(2)}%`}
            </p>
          </div>

          <div className="bg-gray-50 p-4 rounded-lg">
            <h3 className="text-lg font-semibold text-gray-800 mb-2">
              Last Updated
            </h3>
            <p className="text-lg text-gray-600">
              {isLoading || data == null
                ? 'Fetching latest weather...'
                : format(data.weather.timestamp, 'MMM d, yyyy HH:mm:ss')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
