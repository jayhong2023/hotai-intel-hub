import { loadDotEnv, saveEnvVars, hasEnvFile, EnvValidationError } from '../env.ts';

// Ensure .env is loaded before reading process.env
loadDotEnv();

const CONTROL_CHARS_RE = /[\r\n\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export class LlmConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmConfigValidationError';
  }
}

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  fastModel: string;
  strongModel: string;
}

const runtimeConfig: LlmConfig = {
  apiKey: process.env.LLM_API_KEY || '',
  baseUrl: (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/$/, ''),
  fastModel: process.env.LLM_FAST_MODEL || 'deepseek-chat',
  strongModel: process.env.LLM_STRONG_MODEL || 'deepseek-chat',
};

function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return `${key.slice(0, 2)}****`;
  return `${key.slice(0, 5)}****${key.slice(-4)}`;
}

function assertOptionalStringField(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new LlmConfigValidationError(`${fieldName} must be a string`);
  }
  if (CONTROL_CHARS_RE.test(value)) {
    throw new LlmConfigValidationError(`${fieldName} must not contain newlines or control characters`);
  }
  return value.trim();
}

export function getLlmStatus() {
  return {
    configured: Boolean(runtimeConfig.apiKey),
    maskedKey: maskApiKey(runtimeConfig.apiKey),
    persistedToEnv: hasEnvFile(),
    mode: runtimeConfig.apiKey ? ('llm_gateway' as const) : ('heuristic_fallback' as const),
    baseUrl: runtimeConfig.baseUrl,
    fastModel: runtimeConfig.fastModel,
    strongModel: runtimeConfig.strongModel,
  };
}

export function updateLlmConfig(rawPatch: unknown) {
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
    throw new LlmConfigValidationError('Request body must be a JSON object');
  }
  const patch = rawPatch as Record<string, unknown>;

  if (patch.clearApiKey !== undefined && typeof patch.clearApiKey !== 'boolean') {
    throw new LlmConfigValidationError('clearApiKey must be a boolean');
  }

  const nextApiKeyInput = assertOptionalStringField(patch.apiKey, 'apiKey');
  const nextBaseUrlInput = assertOptionalStringField(patch.baseUrl, 'baseUrl');
  const nextFastModelInput = assertOptionalStringField(patch.fastModel, 'fastModel');
  const nextStrongModelInput = assertOptionalStringField(patch.strongModel, 'strongModel');

  let validatedBaseUrl = runtimeConfig.baseUrl;
  if (nextBaseUrlInput !== undefined && nextBaseUrlInput.length > 0) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(nextBaseUrlInput);
    } catch {
      throw new LlmConfigValidationError('baseUrl must be a valid http:// or https:// URL');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new LlmConfigValidationError('baseUrl protocol must be http: or https:');
    }
    validatedBaseUrl = nextBaseUrlInput.replace(/\/$/, '');
  }

  const nextConfig: LlmConfig = {
    apiKey: patch.clearApiKey ? '' : nextApiKeyInput ? nextApiKeyInput : runtimeConfig.apiKey,
    baseUrl: validatedBaseUrl,
    fastModel: nextFastModelInput ? nextFastModelInput : runtimeConfig.fastModel,
    strongModel: nextStrongModelInput ? nextStrongModelInput : runtimeConfig.strongModel,
  };

  try {
    // Persist to .env BEFORE mutating runtimeConfig so invalid values never leave dirty state
    saveEnvVars({
      LLM_API_KEY: nextConfig.apiKey,
      LLM_BASE_URL: nextConfig.baseUrl,
      LLM_FAST_MODEL: nextConfig.fastModel,
      LLM_STRONG_MODEL: nextConfig.strongModel,
    });
  } catch (err) {
    if (err instanceof EnvValidationError) {
      throw new LlmConfigValidationError(err.message);
    }
    throw err;
  }

  runtimeConfig.apiKey = nextConfig.apiKey;
  runtimeConfig.baseUrl = nextConfig.baseUrl;
  runtimeConfig.fastModel = nextConfig.fastModel;
  runtimeConfig.strongModel = nextConfig.strongModel;

  return getLlmStatus();
}

export async function testLlmConnection(): Promise<{
  ok: boolean;
  latencyMs: number;
  model: string;
  baseUrl: string;
  replyPreview?: string;
  error?: string;
}> {
  const start = Date.now();
  if (!runtimeConfig.apiKey) {
    return {
      ok: false,
      latencyMs: 0,
      model: runtimeConfig.fastModel,
      baseUrl: runtimeConfig.baseUrl,
      error: '尚未配置 API Key，请先填入并保存后再测试。',
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(`${runtimeConfig.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${runtimeConfig.apiKey}`,
      },
      body: JSON.stringify({
        model: runtimeConfig.fastModel,
        temperature: 0,
        max_tokens: 32,
        messages: [{ role: 'user', content: 'Reply with a short OK confirmation.' }],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      const errText = await res.text();
      return {
        ok: false,
        latencyMs,
        model: runtimeConfig.fastModel,
        baseUrl: runtimeConfig.baseUrl,
        error: `HTTP ${res.status}: ${errText.slice(0, 220)}`,
      };
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim() || 'OK';
    return {
      ok: true,
      latencyMs,
      model: runtimeConfig.fastModel,
      baseUrl: runtimeConfig.baseUrl,
      replyPreview: content.slice(0, 120),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      model: runtimeConfig.fastModel,
      baseUrl: runtimeConfig.baseUrl,
      error: err instanceof Error ? err.message : '连接超时或网络异常',
    };
  }
}

export async function callLlmJson<T>(
  systemPrompt: string,
  userPrompt: string,
  tier: 'fast' | 'strong' = 'fast'
): Promise<T | null> {
  if (!runtimeConfig.apiKey) return null;

  const model = tier === 'strong' ? runtimeConfig.strongModel : runtimeConfig.fastModel;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);
    const res = await fetch(`${runtimeConfig.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${runtimeConfig.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;
    const cleaned = content.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    return JSON.parse(cleaned) as T;
  } catch {
    return null;
  }
}
