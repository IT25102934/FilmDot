import { GoogleGenAI } from '@google/genai';

export const GEMINI_API_KEY_STORAGE_KEY = 'filmdot_gemini_api_key';
export const GEMINI_MODEL_STORAGE_KEY = 'filmdot_gemini_model';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/**
 * Custom error class for missing API key with standard error code.
 */
export class MissingApiKeyError extends Error {
  constructor(
    message = 'No Gemini API key found. Please enter your free API key in Settings, or get one at Google AI Studio.'
  ) {
    super(message);
    this.name = 'MissingApiKeyError';
    this.code = 'NO_API_KEY';
  }
}

/**
 * Retrieves the currently active Gemini API key:
 * 1. Checks localStorage for a user-entered key.
 * 2. Falls back to import.meta.env.VITE_GEMINI_API_KEY if present locally.
 * 3. Returns null if neither is configured.
 */
export function getGeminiApiKey() {
  if (typeof window !== 'undefined' && window.localStorage) {
    const stored = window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY);
    if (stored && stored.trim()) {
      return stored.trim();
    }
  }
  const envKey = import.meta.env.VITE_GEMINI_API_KEY;
  if (envKey && envKey.trim() && envKey !== 'your_gemini_api_key_here') {
    return envKey.trim();
  }
  return null;
}

/**
 * Returns the source of the current API key:
 * 'localStorage' | 'env' | 'none'
 */
export function getApiKeySource() {
  if (typeof window !== 'undefined' && window.localStorage) {
    const stored = window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY);
    if (stored && stored.trim()) {
      return 'localStorage';
    }
  }
  const envKey = import.meta.env.VITE_GEMINI_API_KEY;
  if (envKey && envKey.trim() && envKey !== 'your_gemini_api_key_here') {
    return 'env';
  }
  return 'none';
}

/**
 * Stores or clears user's Gemini API key in localStorage.
 *
 * @param {string|null} key - The API key to store, or null/empty to clear.
 */
export function setGeminiApiKey(key) {
  if (typeof window !== 'undefined' && window.localStorage) {
    if (key && key.trim()) {
      window.localStorage.setItem(GEMINI_API_KEY_STORAGE_KEY, key.trim());
    } else {
      window.localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
    }
  }
}

/**
 * Checks if a valid API key is available (either in localStorage or in env).
 */
export function hasGeminiApiKey() {
  return Boolean(getGeminiApiKey());
}

/**
 * Retrieves the active Gemini model from localStorage, automatically migrating
 * any retired model strings (gemini-1.5, gemini-2.0, gemini-2.5) to
 * DEFAULT_GEMINI_MODEL.
 */
export function getGeminiModel() {
  if (typeof window !== 'undefined' && window.localStorage) {
    const stored = window.localStorage.getItem(GEMINI_MODEL_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      // Migrate any retired model (1.x or 2.x family) → current default
      if (/^(?:models\/)?gemini-[12]\./i.test(trimmed)) {
        window.localStorage.setItem(GEMINI_MODEL_STORAGE_KEY, DEFAULT_GEMINI_MODEL);
        return DEFAULT_GEMINI_MODEL;
      }
      return trimmed;
    }
  }
  return DEFAULT_GEMINI_MODEL;
}

/**
 * Initializes and returns a GoogleGenAI instance using the active API key.
 * Throws MissingApiKeyError if no key is configured.
 */
function getGenAIClient() {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new MissingApiKeyError(
      'Gemini API key is not configured. Please enter your free API key in Settings, or get one from Google AI Studio (https://aistudio.google.com/app/apikey).'
    );
  }
  return new GoogleGenAI({ apiKey });
}

/**
 * Parses screenplay text into a structured shot list using Google Gemini.
 *
 * @param {string} scriptText - The raw screenplay text to parse into shots.
 * @returns {Promise<Array<{
 *   shot_id: string,
 *   scene_number: number|string,
 *   shot_type: string,
 *   camera_movement: string,
 *   lens: string,
 *   lensType: string,
 *   lighting: string,
 *   lightingTemp: string,
 *   description: string,
 *   characters: string[]
 * }>>} An array of parsed shot objects.
 */
export async function parseScriptToShots(scriptText) {
  if (!scriptText || typeof scriptText !== 'string' || scriptText.trim() === '') {
    throw new Error('Please provide valid screenplay text to parse.');
  }

  const ai = getGenAIClient();

  const prompt = `Split this script/notes into individual cinematic shots.

Rules:
- Increment scene_number on every INT/EXT heading (even informal like "int room").
- Mandatory cut on EVERY explicit shot marker ("shot 1", "shot two", etc.) AND on EVERY separate beat, action, object/insert, reaction, or dialogue line.
- NEVER combine multiple beats or lines into 1 shot (e.g. sleeping -> alarm rings -> jumps out of bed = 3 separate shots).
- Concise description (1 sentence). Always return a JSON array.

Fields per object:
shot_id ("SHOT-001"..), scene_number (int), shot_type (EWS|WS|MS|MCU|CU|ECU|OTS|POV|Low Angle Hero Shot), camera_movement (Static|Dolly In|Dolly Out|Pan|Tilt|Tracking|Steadicam|Handheld|Crane), lens (e.g. "35mm T1.3"), lensType ("Static (Prime)"|"Conditional (Zoom)"), lighting, lightingTemp ("3200K"|"5600K"|"Neon RGB"), description, characters (string[]).

Script:
"""
${scriptText}
"""`;

  const primaryModel = getGeminiModel();
  // Only use gemini-3.8-flash — all older models are retired
  const modelsToTry = Array.from(new Set([primaryModel, DEFAULT_GEMINI_MODEL]));
  let lastError = null;

  const isTransientOverload = (err) =>
    err?.status === 503 ||
    err?.status === 429 ||
    err?.code === 503 ||
    err?.code === 429 ||
    err?.error?.code === 503 ||
    err?.error?.code === 429 ||
    err?.message?.includes('UNAVAILABLE') ||
    err?.message?.includes('high demand') ||
    err?.message?.includes('RESOURCE_EXHAUSTED');

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  for (const model of modelsToTry) {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            temperature: 0.2,
          },
        });

        const responseText = response.text;
        if (!responseText) {
          throw new Error('Gemini returned an empty response.');
        }

        const parsedData = JSON.parse(responseText);
        if (Array.isArray(parsedData)) {
          return parsedData;
        } else if (Array.isArray(parsedData.shots)) {
          return parsedData.shots;
        }
        return [parsedData];
      } catch (err) {
        lastError = err;
        // If it's an API key error or authentication issue, do not retry
        if (
          err?.status === 401 ||
          err?.status === 403 ||
          err?.message?.includes('API_KEY_INVALID') ||
          err?.message?.includes('API key not valid')
        ) {
          throw new Error(
            'Your Gemini API key is invalid or has expired. Please verify your key in Settings or generate a new one at Google AI Studio.'
          );
        }
        // Retry transient 503 / 429 overload errors with short backoff
        if (isTransientOverload(err)) {
          if (attempt < maxAttempts) {
            await sleep(attempt * 1500);
            continue;
          }
          throw new Error(
            'Gemini is temporarily experiencing high demand (503). Please wait a few seconds and try again.'
          );
        }
        // If model not found / deprecated (404), continue to next fallback model
        if (
          err?.status === 404 ||
          err?.code === 404 ||
          err?.error?.code === 404 ||
          err?.message?.includes('not found') ||
          err?.message?.includes('NotFound') ||
          err?.message?.includes('NOT_FOUND') ||
          err?.message?.includes('no longer available')
        ) {
          break;
        }
        // For JSON parsing errors or other errors on valid responses, throw
        if (err instanceof SyntaxError) {
          throw new Error(`Failed to parse Gemini response as JSON: ${err.message}`);
        }
        break;
      }
    }
  }

  throw lastError || new Error('Failed to generate shots with Gemini.');
}

export default {
  parseScriptToShots,
  getGeminiApiKey,
  getApiKeySource,
  setGeminiApiKey,
  hasGeminiApiKey,
  getGeminiModel,
  MissingApiKeyError,
  GEMINI_API_KEY_STORAGE_KEY,
  GEMINI_MODEL_STORAGE_KEY,
  DEFAULT_GEMINI_MODEL,
};
