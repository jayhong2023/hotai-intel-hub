import { loadDotEnv, saveEnvVars, hasEnvFile } from '../env.ts';

// Ensure .env is loaded before reading process.env
loadDotEnv();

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

export function updateLlmConfig(patch: Partial<LlmConfig> & { clearApiKey?: boolean }) {
  if (patch.clearApiKey) {
    runtimeConfig.apiKey = '';
  } else if (patch.apiKey !== undefined && patch.apiKey.trim()) {
    runtimeConfig.apiKey = patch.apiKey.trim();
  }
  if (patch.baseUrl !== undefined && patch.baseUrl.trim()) {
    runtimeConfig.baseUrl = patch.baseUrl.trim().replace(/\/$/, '');
  }
  if (patch.fastModel !== undefined && patch.fastModel.trim()) {
    runtimeConfig.fastModel = patch.fastModel.trim();
  }
  if (patch.strongModel !== undefined && patch.strongModel.trim()) {
    runtimeConfig.strongModel = patch.strongModel.trim();
  }

  // Persist to .env so settings survive restarts
  saveEnvVars({
    LLM_API_KEY: runtimeConfig.apiKey,
    LLM_BASE_URL: runtimeConfig.baseUrl,
    LLM_FAST_MODEL: runtimeConfig.fastModel,
    LLM_STRONG_MODEL: runtimeConfig.strongModel,
  });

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
