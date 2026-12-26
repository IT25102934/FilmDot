import { GoogleGenAI, Type } from '@google/genai';

export const GEMINI_API_KEY_STORAGE_KEY = 'filmdot_gemini_api_key';
export const GEMINI_MODEL_STORAGE_KEY = 'filmdot_gemini_model';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

/**
 * Ordered fallback chain of fast, active Gemini models.
 * If the primary model is busy (503/429) or unavailable (404) on a device/key,
 * we automatically fall through to the next model in this list.
 */
export const FALLBACK_GEMINI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemini-flash-latest',
  'gemini-2.5-flash',
];

const REQUEST_TIMEOUT_MS = 25000;
const CHUNK_CHAR_LIMIT = 5500;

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
 * Returns true if a stored model ID belongs to a retired or invalid family
 * (e.g. gemini-1.x, gemini-2.0, gemini-2.1, gemini-2.2, or non-gemini strings).
 */
function isRetiredOrInvalidModel(modelName) {
  const cleaned = modelName.replace(/^models\//i, '').trim();
  if (!/^gemini-/i.test(cleaned)) return true;
  if (/^gemini-(1\.|2\.[0-4])/i.test(cleaned)) return true;
  return false;
}

/**
 * Retrieves the active Gemini model from localStorage, automatically migrating
 * any retired/invalid model strings (1.x, 2.0, 2.1, etc.) to DEFAULT_GEMINI_MODEL.
 */
export function getGeminiModel() {
  if (typeof window !== 'undefined' && window.localStorage) {
    const stored = window.localStorage.getItem(GEMINI_MODEL_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim().replace(/^models\//i, '');
      if (isRetiredOrInvalidModel(trimmed)) {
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

const SHOT_LIST_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      scene_number: {
        type: Type.INTEGER,
        description: '1-based scene number. Increment only on scene headings (INT./EXT.).',
      },
      shot_type: {
        type: Type.STRING,
        description:
          'Shot framing, e.g. Establishing Wide Shot (EWS), Wide Shot (WS / Master), Medium Shot (MS), Medium Close-up (MCU), Close-up (CU), Extreme Close-up (ECU), Over-the-Shoulder (OTS), Point of View (POV).',
      },
      camera_movement: {
        type: Type.STRING,
        description:
          'Camera movement if stated or clearly implied, otherwise Static (Locked-off / Tripod).',
      },
      lens: {
        type: Type.STRING,
        description: 'Standard focal length, e.g. 35mm Narrative Standard (T1.3) — Cinematic Normal.',
      },
      lensType: {
        type: Type.STRING,
        description: 'Either "Static (Prime)" or "Conditional (Zoom)".',
      },
      lighting: {
        type: Type.STRING,
        description: 'Lighting style implied by scene (e.g. Daylight, Night, Practical, Low-Key).',
      },
      lightingTemp: {
        type: Type.STRING,
        description: 'Color temperature: "3200K (Tungsten Warm)", "5600K (Daylight Cool)", or "Stylized Neon RGB / Duo-Tone".',
      },
      description: {
        type: Type.STRING,
        description:
          'The EXACT text cut directly from the script for this shot. Do NOT rewrite, embellish, or invent details not in the script.',
      },
      characters: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Character names appearing or speaking in this shot.',
      },
    },
    required: ['scene_number', 'shot_type', 'camera_movement', 'description', 'characters'],
  },
};

const SYSTEM_INSTRUCTION = `You are a precise script-to-shot splitter for filmmakers.
Your ONLY job is to cut the provided screenplay/notes into separate shots faithfully.

STRICT RULES:
1. CUT, DO NOT REWRITE: Put the exact script text for each shot into "description" (you may trim extra whitespace/newlines, and include the character name before their dialogue like "JOHN: I'm leaving."). NEVER invent visual details, camera prose, props, emotions, or backstory that are not written in the script.
2. NATURAL SHOT BOUNDARIES ONLY:
   - Increment "scene_number" on every scene heading (INT., EXT., INT/EXT, or location header).
   - Start a new shot on:
     a) Explicit shot/camera cues if written in the script (e.g., "SHOT 1", "CLOSE ON", "ANGLE ON", "INSERT", "POV").
     b) Each separate action paragraph or distinct beat.
     c) Each character's dialogue block.
   - Do NOT artificially split a single continuous sentence or single action line into multiple micro-shots.
3. KEEP TECHNICAL FIELDS SIMPLE: Use standard, minimal values for shot_type, camera_movement, lens, lensType, lighting, and lightingTemp based only on what the script states or implies (default to "Medium Shot (MS)" and "Static (Locked-off / Tripod)" when not specified).
4. PRESERVE ORDER: Cover the script from start to finish in exact order without skipping or duplicating lines.`;

function buildPrompt(chunkText, startingSceneNumber = 1) {
  return `Cut and separate the following script segment into a JSON array of shots.
Start scene_number at ${startingSceneNumber} (increment only when a new scene heading appears).
Remember: copy the exact script text into "description" for each shot — do not over-describe or invent details.

Script:
"""
${chunkText}
"""`;
}

/**
 * Splits long scripts into manageable chunks at scene headings or blank-line boundaries
 * so requests stay fast and avoid output truncation on any device.
 */
export function splitScriptIntoChunks(scriptText, maxChars = CHUNK_CHAR_LIMIT) {
  const trimmed = scriptText.trim();
  if (trimmed.length <= maxChars) {
    return [trimmed];
  }

  const lines = trimmed.split(/\r?\n/);
  const chunks = [];
  let currentLines = [];
  let currentLen = 0;

  const isSceneHeading = (line) =>
    /^\s*(?:\d+\s+)?(?:INT\.|EXT\.|INT\.?\s*\/\s*EXT\.|I\s*\/\s*E\.)\b/i.test(line);

  for (const line of lines) {
    const lineLen = line.length + 1;
    const wouldExceed = currentLen + lineLen > maxChars && currentLines.length > 0;

    if (wouldExceed && (isSceneHeading(line) || line.trim() === '')) {
      chunks.push(currentLines.join('\n').trim());
      currentLines = [];
      currentLen = 0;
    }

    currentLines.push(line);
    currentLen += lineLen;

    // Hard split if a single huge block has no blank lines
    if (currentLen >= maxChars * 1.35) {
      chunks.push(currentLines.join('\n').trim());
      currentLines = [];
      currentLen = 0;
    }
  }

  if (currentLines.length > 0) {
    const tail = currentLines.join('\n').trim();
    if (tail) chunks.push(tail);
  }

  return chunks.length > 0 ? chunks : [trimmed];
}

/**
 * Extracts a JSON array of shot objects from raw model output,
 * gracefully handling markdown code fences or wrapper objects.
 */
export function extractShotsFromResponseText(responseText) {
  if (!responseText || typeof responseText !== 'string') {
    throw new Error('Gemini returned an empty response.');
  }

  let cleaned = responseText.trim();
  // Strip markdown code fences if a model emits them despite responseMimeType
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Fallback: extract first JSON array or object block
    const arrayStart = cleaned.indexOf('[');
    const arrayEnd = cleaned.lastIndexOf(']');
    if (arrayStart !== -1 && arrayEnd > arrayStart) {
      parsed = JSON.parse(cleaned.slice(arrayStart, arrayEnd + 1));
    } else {
      throw new SyntaxError('Response did not contain valid JSON.');
    }
  }

  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.shots)) return parsed.shots;
  if (parsed && Array.isArray(parsed.scenes)) return parsed.scenes;
  if (parsed && typeof parsed === 'object') return [parsed];
  throw new Error('Unexpected response format from Gemini.');
}

/**
 * Normalizes raw parsed shot objects so every shot has clean, consistent fields
 * matching the UI and IndexedDB schema.
 */
export function normalizeShots(rawShots, startIndex = 0) {
  if (!Array.isArray(rawShots)) return [];

  return rawShots
    .filter((shot) => shot && typeof shot === 'object')
    .map((shot, idx) => {
      const description =
        typeof shot.description === 'string' && shot.description.trim()
          ? shot.description.trim()
          : typeof shot.action === 'string' && shot.action.trim()
            ? shot.action.trim()
            : 'No description provided.';

      const parsedScene = Number.parseInt(shot.scene_number ?? shot.scene ?? 1, 10);
      const sceneNumber = Number.isFinite(parsedScene) && parsedScene > 0 ? parsedScene : 1;

      const characters = Array.isArray(shot.characters)
        ? Array.from(
            new Set(
              shot.characters
                .map((c) => (typeof c === 'string' ? c.trim() : ''))
                .filter(Boolean)
            )
          )
        : [];

      const lensType =
        shot.lensType === 'Conditional (Zoom)' ? 'Conditional (Zoom)' : 'Static (Prime)';

      return {
        shot_id: `SHOT-${String(startIndex + idx + 1).padStart(3, '0')}`,
        scene_number: sceneNumber,
        shot_type:
          (typeof shot.shot_type === 'string' && shot.shot_type.trim()) || 'Medium Shot (MS)',
        camera_movement:
          (typeof shot.camera_movement === 'string' && shot.camera_movement.trim()) ||
          'Static (Locked-off / Tripod)',
        lens:
          (typeof shot.lens === 'string' && shot.lens.trim()) ||
          '35mm Narrative Standard (T1.3) — Cinematic Normal',
        lensType,
        lighting:
          (typeof shot.lighting === 'string' && shot.lighting.trim()) ||
          'Diffused Softbox (Window light / overcast day)',
        lightingTemp:
          (typeof shot.lightingTemp === 'string' && shot.lightingTemp.trim()) ||
          '5600K (Daylight Cool)',
        description,
        characters,
      };
    });
}

function getErrorStatus(err) {
  return err?.status ?? err?.code ?? err?.error?.code ?? null;
}

function isAuthError(err) {
  const status = getErrorStatus(err);
  const msg = String(err?.message || '');
  return (
    status === 401 ||
    status === 403 ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('API key not valid') ||
    msg.includes('PERMISSION_DENIED')
  );
}

function isTransientError(err) {
  const status = getErrorStatus(err);
  const msg = String(err?.message || '');
  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('quota') ||
    msg.includes('timeout') ||
    msg.includes('Timed out') ||
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError')
  );
}

function isModelUnavailableError(err) {
  const status = getErrorStatus(err);
  const msg = String(err?.message || '');
  return (
    status === 404 ||
    msg.includes('not found') ||
    msg.includes('NotFound') ||
    msg.includes('NOT_FOUND') ||
    msg.includes('no longer available') ||
    msg.includes('is not supported for generateContent')
  );
}

function isInvalidConfigError(err) {
  const status = getErrorStatus(err);
  const msg = String(err?.message || '');
  return status === 400 && (msg.includes('thinking') || msg.includes('Invalid argument'));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout(promise, ms, label = 'Gemini request') {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

/**
 * Discovers an available Flash model from the API if all static fallback models 404.
 */
async function discoverAvailableFlashModel(ai, alreadyTried) {
  try {
    const pager = await withTimeout(ai.models.list(), 10000, 'Model discovery');
    const candidates = [];
    for await (const m of pager) {
      const name = String(m?.name || '').replace(/^models\//, '');
      const methods = m?.supportedGenerationMethods || m?.supportedActions || [];
      const supportsGenerate =
        methods.length === 0 || methods.some((act) => /generateContent/i.test(act));
      if (name && supportsGenerate && /gemini/i.test(name) && !alreadyTried.has(name)) {
        candidates.push(name);
      }
    }
    // Prefer flash models first
    candidates.sort((a, b) => {
      const aFlash = /flash/i.test(a) ? 0 : 1;
      const bFlash = /flash/i.test(b) ? 0 : 1;
      return aFlash - bFlash;
    });
    return candidates[0] || null;
  } catch {
    return null;
  }
}

async function generateChunkWithModel(ai, model, chunkText, startingSceneNumber, useThinkingBudget = true) {
  const config = {
    systemInstruction: SYSTEM_INSTRUCTION,
    responseMimeType: 'application/json',
    responseSchema: SHOT_LIST_SCHEMA,
    temperature: 0.1,
  };

  if (useThinkingBudget) {
    config.thinkingConfig = { thinkingBudget: 0 };
  }

  const response = await withTimeout(
    ai.models.generateContent({
      model,
      contents: buildPrompt(chunkText, startingSceneNumber),
      config,
    }),
    REQUEST_TIMEOUT_MS,
    `Gemini (${model})`
  );

  return extractShotsFromResponseText(response?.text);
}

/**
 * Parses a single script chunk across the ordered model fallback chain.
 */
async function parseChunkWithFallback(ai, chunkText, startingSceneNumber) {
  const primaryModel = getGeminiModel();
  const modelsToTry = Array.from(new Set([primaryModel, ...FALLBACK_GEMINI_MODELS]));
  const triedModels = new Set();
  let lastError = null;
  let allModels404 = true;

  const tryModel = async (model) => {
    triedModels.add(model);
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await generateChunkWithModel(ai, model, chunkText, startingSceneNumber, true);
      } catch (err) {
        let activeErr = err;
        lastError = activeErr;

        // If this model doesn't support thinkingConfig, retry immediately without it
        if (isInvalidConfigError(activeErr)) {
          try {
            return await generateChunkWithModel(ai, model, chunkText, startingSceneNumber, false);
          } catch (innerErr) {
            lastError = innerErr;
            activeErr = innerErr;
          }
        }

        if (isAuthError(activeErr)) {
          throw new Error(
            'Your Gemini API key is invalid or has expired. Please verify your key in Settings or generate a new one at Google AI Studio.'
          );
        }

        if (isModelUnavailableError(activeErr)) {
          // Move immediately to next fallback model
          return null;
        }

        allModels404 = false;

        if (isTransientError(activeErr)) {
          if (attempt < maxAttempts) {
            const jitter = Math.floor(Math.random() * 400);
            await sleep(attempt * 900 + jitter);
            continue;
          }
          // Exhausted retries on this model -> fall through to next model
          return null;
        }

        // JSON syntax error or unexpected response -> retry once, then fall through
        if (activeErr instanceof SyntaxError && attempt < maxAttempts) {
          await sleep(400);
          continue;
        }
        return null;
      }
    }
    return null;
  };

  for (const model of modelsToTry) {
    const result = await tryModel(model);
    if (result) return result;
  }

  // Last-resort dynamic discovery if all hardcoded models were unavailable (404)
  if (allModels404) {
    const discovered = await discoverAvailableFlashModel(ai, triedModels);
    if (discovered) {
      const result = await tryModel(discovered);
      if (result) return result;
    }
  }

  if (lastError && isTransientError(lastError)) {
    throw new Error(
      'All Gemini models are currently busy or rate-limited. Please wait a moment and try again, or use Split Locally (Offline).'
    );
  }

  throw lastError || new Error('Failed to split script with Gemini.');
}

/**
 * Parses screenplay text into a structured shot list using Google Gemini.
 * Uses strict script-faithful extraction, schema-enforced JSON output,
 * multi-model fallback, and chunking for long scripts.
 *
 * @param {string} scriptText - The raw screenplay text to parse into shots.
 * @returns {Promise<Array<{
 *   shot_id: string,
 *   scene_number: number,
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
  const chunks = splitScriptIntoChunks(scriptText);
  const allShots = [];
  let nextSceneNumber = 1;

  for (const chunk of chunks) {
    const rawChunkShots = await parseChunkWithFallback(ai, chunk, nextSceneNumber);
    const normalized = normalizeShots(rawChunkShots, allShots.length);
    if (normalized.length > 0) {
      allShots.push(...normalized);
      nextSceneNumber = normalized[normalized.length - 1].scene_number;
    }
  }

  if (allShots.length === 0) {
    throw new Error('Gemini returned no shots for this script. Try adding more script text or use Split Locally (Offline).');
  }

  return allShots;
}

export default {
  parseScriptToShots,
  getGeminiApiKey,
  getApiKeySource,
  setGeminiApiKey,
  hasGeminiApiKey,
  getGeminiModel,
  splitScriptIntoChunks,
  extractShotsFromResponseText,
  normalizeShots,
  MissingApiKeyError,
  GEMINI_API_KEY_STORAGE_KEY,
  GEMINI_MODEL_STORAGE_KEY,
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODELS,
};
