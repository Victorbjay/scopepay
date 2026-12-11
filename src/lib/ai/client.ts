import 'server-only';
import { z } from 'zod';
import { getAiEnv } from '@/lib/env';

export type AiProvider = 'gemini' | 'anthropic' | 'openai';

const DEFAULT_TIMEOUT_MS = 15_000;

const DEFAULT_PROVIDER_SETTINGS: Record<
  AiProvider,
  { model: string; baseUrl: string }
> = {
  gemini: {
    model: 'gemini-3.5-flash-lite',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  anthropic: {
    model: 'claude-3-5-haiku-latest',
    baseUrl: 'https://api.anthropic.com/v1',
  },
  openai: {
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
  },
};

export class AiConfigurationError extends Error {
  readonly status = 503;
  readonly code = 'AI_NOT_CONFIGURED';

  constructor(message = 'AI service is not configured on the server.') {
    super(message);
    this.name = 'AiConfigurationError';
  }
}

export class AiTimeoutError extends Error {
  readonly status = 504;
  readonly code = 'AI_TIMEOUT';

  constructor(message = 'AI provider request timed out.') {
    super(message);
    this.name = 'AiTimeoutError';
  }
}

export class AiProviderError extends Error {
  readonly status = 502;
  readonly code = 'AI_PROVIDER_ERROR';

  constructor(message = 'AI provider returned an unexpected error.') {
    super(message);
    this.name = 'AiProviderError';
  }
}

export interface ResolvedAiConfig {
  provider: AiProvider;
  apiKey: string;
  model: string;
  baseUrl: string;
}

function inferProviderFromApiKey(apiKey: string): AiProvider {
  if (apiKey.startsWith('AIza') || apiKey.startsWith('AQ.')) {
    return 'gemini';
  }
  if (apiKey.startsWith('sk-ant-')) {
    return 'anthropic';
  }
  return 'openai';
}

function parseProvider(rawProvider: string | undefined, apiKey: string): AiProvider {
  if (!rawProvider) {
    return inferProviderFromApiKey(apiKey);
  }
  const normalized = rawProvider.trim().toLowerCase();
  if (normalized === 'gemini' || normalized === 'anthropic' || normalized === 'openai') {
    return normalized;
  }
  throw new AiConfigurationError(
    `Unsupported AI_PROVIDER "${rawProvider}". Expected gemini, anthropic, or openai.`
  );
}

function normalizeBaseUrl(rawBaseUrl: string | undefined, fallbackUrl: string): string {
  const candidate = rawBaseUrl?.trim() || fallbackUrl;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new AiConfigurationError('AI_BASE_URL must be a valid HTTP/HTTPS URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AiConfigurationError('AI_BASE_URL must use http or https protocol.');
  }
  return candidate.replace(/\/+$/, '');
}

export function resolveAiConfig(): ResolvedAiConfig {
  let env: ReturnType<typeof getAiEnv>;
  try {
    env = getAiEnv();
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new AiConfigurationError(
        'AI_API_KEY is missing or empty. Configure AI_API_KEY in server environment.'
      );
    }
    throw new AiConfigurationError('Unable to load AI server configuration.');
  }

  const provider = parseProvider(env.AI_PROVIDER, env.AI_API_KEY);
  const defaults = DEFAULT_PROVIDER_SETTINGS[provider];
  const model = env.AI_MODEL?.trim() || defaults.model;
  const baseUrl = normalizeBaseUrl(env.AI_BASE_URL, defaults.baseUrl);

  return {
    provider,
    apiKey: env.AI_API_KEY,
    model,
    baseUrl,
  };
}

export interface AiCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  timeoutMs?: number;
}

export interface AiCompletionResult {
  text: string;
  provider: AiProvider;
  model: string;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const name = 'name' in error ? String((error as { name: unknown }).name) : '';
  return name === 'TimeoutError' || name === 'AbortError';
}

function extractGeminiText(payload: unknown): string {
  const data = payload as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: unknown }> };
    }>;
  };
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
}

function extractAnthropicText(payload: unknown): string {
  const data = payload as {
    content?: Array<{ type?: unknown; text?: unknown }>;
  };
  if (!Array.isArray(data?.content)) {
    return '';
  }
  return data.content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
    .trim();
}

function extractOpenAiText(payload: unknown): string {
  const data = payload as {
    choices?: Array<{
      message?: {
        content?: unknown;
      };
    }>;
  };
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map((item) =>
        item && typeof item === 'object' && 'text' in item && typeof item.text === 'string'
          ? item.text
          : ''
      )
      .join('')
      .trim();
  }
  return '';
}

function buildGeminiEndpoint(baseUrl: string, model: string): string {
  return `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
}

function formatAiHttpError(provider: AiProvider, status: number): string {
  if (status === 401 || status === 403) {
    return `AI key rejected by ${provider} (HTTP ${status}). Check AI_API_KEY in .env.local.`;
  }
  if (status === 429) {
    return `AI rate limit reached on ${provider} (HTTP 429). Please wait a moment and try again.`;
  }
  return `AI service (${provider}) returned an error (HTTP ${status}). Please try again.`;
}

export async function requestAiJsonCompletion(
  input: AiCompletionRequest
): Promise<AiCompletionResult> {
  const config = resolveAiConfig();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let activeModel = config.model;

  let endpoint: string;
  let headers: Record<string, string>;
  let body: Record<string, unknown>;

  if (config.provider === 'gemini') {
    endpoint = buildGeminiEndpoint(config.baseUrl, activeModel);
    headers = {
      'Content-Type': 'application/json',
      'x-goog-api-key': config.apiKey,
    };
    body = {
      systemInstruction: {
        parts: [{ text: input.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: input.userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    };
  } else if (config.provider === 'anthropic') {
    endpoint = `${config.baseUrl}/messages`;
    headers = {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    };
    body = {
      model: activeModel,
      max_tokens: 4096,
      temperature: 0.2,
      system: input.systemPrompt,
      messages: [
        {
          role: 'user',
          content: input.userPrompt,
        },
      ],
    };
  } else {
    endpoint = config.baseUrl.endsWith('/chat/completions')
      ? config.baseUrl
      : `${config.baseUrl}/chat/completions`;
    headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    };
    body = {
      model: activeModel,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.userPrompt },
      ],
    };
  }

  const sendRequest = async (targetUrl: string): Promise<Response> => {
    try {
      return await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (isAbortOrTimeoutError(error)) {
        throw new AiTimeoutError(
          `AI provider (${config.provider}) timed out after 15 seconds.`
        );
      }
      throw new AiProviderError(
        `Network error communicating with AI provider (${config.provider}).`
      );
    }
  };

  let response = await sendRequest(endpoint);

  if (
    !response.ok &&
    response.status === 404 &&
    config.provider === 'gemini' &&
    !process.env.AI_MODEL?.trim() &&
    activeModel !== 'gemini-flash-latest'
  ) {
    activeModel = 'gemini-flash-latest';
    response = await sendRequest(buildGeminiEndpoint(config.baseUrl, activeModel));
  }

  if (!response.ok) {
    throw new AiProviderError(
      formatAiHttpError(config.provider, response.status)
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    if (isAbortOrTimeoutError(error)) {
      throw new AiTimeoutError(
        `AI provider (${config.provider}) timed out while reading response.`
      );
    }
    throw new AiProviderError(
      `AI provider (${config.provider}) returned non-JSON response payload.`
    );
  }

  let text = '';
  if (config.provider === 'gemini') {
    text = extractGeminiText(payload);
  } else if (config.provider === 'anthropic') {
    text = extractAnthropicText(payload);
  } else {
    text = extractOpenAiText(payload);
  }

  if (!text) {
    throw new AiProviderError(
      `AI provider (${config.provider}) returned an empty completion.`
    );
  }

  return {
    text,
    provider: config.provider,
    model: activeModel,
  };
}
