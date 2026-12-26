import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockGenerateContent = vi.fn();
const mockListModels = vi.fn();

vi.mock('@google/genai', () => {
  return {
    GoogleGenAI: class MockGoogleGenAI {
      constructor() {
        this.models = {
          generateContent: mockGenerateContent,
          list: mockListModels,
        };
      }
    },
    Type: {
      ARRAY: 'ARRAY',
      OBJECT: 'OBJECT',
      STRING: 'STRING',
      INTEGER: 'INTEGER',
    },
  };
});

import {
  parseScriptToShots,
  getGeminiModel,
  setGeminiApiKey,
  splitScriptIntoChunks,
  extractShotsFromResponseText,
  normalizeShots,
  DEFAULT_GEMINI_MODEL,
  GEMINI_MODEL_STORAGE_KEY,
  MissingApiKeyError,
} from './geminiService';

function setupMockWindow(initialStorage = {}) {
  const store = { ...initialStorage };
  globalThis.window = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
      removeItem: (k) => {
        delete store[k];
      },
    },
  };
  return store;
}

describe('geminiService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_GEMINI_API_KEY', '');
    setupMockWindow();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete globalThis.window;
  });

  describe('getGeminiModel', () => {
    it('migrates retired gemini-1.x, 2.0, and 2.1 models to DEFAULT_GEMINI_MODEL', () => {
      const store = setupMockWindow({ [GEMINI_MODEL_STORAGE_KEY]: 'gemini-2.1-flash' });
      expect(getGeminiModel()).toBe(DEFAULT_GEMINI_MODEL);
      expect(store[GEMINI_MODEL_STORAGE_KEY]).toBe(DEFAULT_GEMINI_MODEL);

      store[GEMINI_MODEL_STORAGE_KEY] = 'models/gemini-2.0-flash';
      expect(getGeminiModel()).toBe(DEFAULT_GEMINI_MODEL);

      store[GEMINI_MODEL_STORAGE_KEY] = 'gemini-1.5-pro';
      expect(getGeminiModel()).toBe(DEFAULT_GEMINI_MODEL);
    });

    it('keeps valid active models', () => {
      setupMockWindow({ [GEMINI_MODEL_STORAGE_KEY]: 'gemini-3.1-flash-lite' });
      expect(getGeminiModel()).toBe('gemini-3.1-flash-lite');
    });
  });

  describe('extractShotsFromResponseText', () => {
    it('parses plain JSON arrays, code-fenced JSON, and wrapper objects', () => {
      expect(extractShotsFromResponseText('[{"description":"A"}]')).toEqual([
        { description: 'A' },
      ]);
      expect(extractShotsFromResponseText('```json\n[{"description":"B"}]\n```')).toEqual([
        { description: 'B' },
      ]);
      expect(extractShotsFromResponseText('{"shots":[{"description":"C"}]}')).toEqual([
        { description: 'C' },
      ]);
    });
  });

  describe('normalizeShots', () => {
    it('assigns sequential SHOT-xxx IDs and fills missing defaults', () => {
      const normalized = normalizeShots(
        [
          { scene_number: 2, description: 'Rain falls.', characters: ['KALE', 'KALE', ' '] },
          { scene_number: 'invalid', action: 'Door opens.' },
        ],
        3
      );

      expect(normalized).toHaveLength(2);
      expect(normalized[0]).toMatchObject({
        shot_id: 'SHOT-004',
        scene_number: 2,
        description: 'Rain falls.',
        characters: ['KALE'],
        shot_type: 'Medium Shot (MS)',
      });
      expect(normalized[1]).toMatchObject({
        shot_id: 'SHOT-005',
        scene_number: 1,
        description: 'Door opens.',
        characters: [],
      });
    });
  });

  describe('splitScriptIntoChunks', () => {
    it('splits long scripts at scene/blank-line boundaries', () => {
      const longScript = [
        'INT. ROOM - DAY\n\n' + 'A'.repeat(150),
        'EXT. STREET - NIGHT\n\n' + 'B'.repeat(150),
      ].join('\n\n');

      const chunks = splitScriptIntoChunks(longScript, 155);
      expect(chunks.length).toBe(2);
      expect(chunks[0]).toContain('INT. ROOM - DAY');
      expect(chunks[1]).toContain('EXT. STREET - NIGHT');
    });
  });

  describe('parseScriptToShots', () => {
    it('throws MissingApiKeyError when no API key is configured', async () => {
      await expect(parseScriptToShots('INT. ROOM - DAY\nJohn sits.')).rejects.toThrow(
        MissingApiKeyError
      );
    });

    it('falls back to the next model when primary model returns 503 or 404', async () => {
      setGeminiApiKey('test-key-123');
      mockGenerateContent
        // First model: 404 Not Found
        .mockRejectedValueOnce({ status: 404, message: 'Model not found' })
        // Second model (gemini-3.1-flash-lite): succeeds
        .mockResolvedValueOnce({
          text: JSON.stringify([
            {
              scene_number: 1,
              shot_type: 'Wide Shot (WS / Master)',
              camera_movement: 'Static (Locked-off / Tripod)',
              description: 'John sits at the desk.',
              characters: ['JOHN'],
            },
          ]),
        });

      const shots = await parseScriptToShots('INT. ROOM - DAY\nJohn sits at the desk.');

      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
      expect(mockGenerateContent.mock.calls[0][0].model).toBe('gemini-3.8-flash');
      expect(mockGenerateContent.mock.calls[1][0].model).toBe('gemini-3.1-flash-lite');
      expect(shots[0]).toMatchObject({
        shot_id: 'SHOT-001',
        scene_number: 1,
        description: 'John sits at the desk.',
        characters: ['JOHN'],
      });
    });

    it('retries without thinkingConfig if a model rejects it with 400', async () => {
      setGeminiApiKey('test-key-123');
      mockGenerateContent
        .mockRejectedValueOnce({ status: 400, message: 'Invalid argument: thinkingConfig' })
        .mockResolvedValueOnce({
          text: JSON.stringify([
            {
              scene_number: 1,
              shot_type: 'Medium Shot (MS)',
              camera_movement: 'Static (Locked-off / Tripod)',
              description: 'Maya looks up.',
              characters: ['MAYA'],
            },
          ]),
        });

      const shots = await parseScriptToShots('Maya looks up.');

      expect(mockGenerateContent).toHaveBeenCalledTimes(2);
      expect(mockGenerateContent.mock.calls[0][0].config.thinkingConfig).toEqual({
        thinkingBudget: 0,
      });
      expect(mockGenerateContent.mock.calls[1][0].config.thinkingConfig).toBeUndefined();
      expect(shots[0].description).toBe('Maya looks up.');
    });

    it('fails fast on 401/403 authentication errors without trying fallback models', async () => {
      setGeminiApiKey('bad-key');
      mockGenerateContent.mockRejectedValueOnce({ status: 401, message: 'API_KEY_INVALID' });

      await expect(parseScriptToShots('INT. LAB - NIGHT\nSparks fly.')).rejects.toThrow(
        /API key is invalid/i
      );
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });
  });
});
