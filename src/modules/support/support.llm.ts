import { env } from '../../config';
import { logger } from '../../shared/logger';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmAdapter {
  readonly name: string;
  complete(messages: LlmMessage[], timeoutMs?: number): Promise<string | null>;
}

class NoOpAdapter implements LlmAdapter {
  readonly name = 'none';

  async complete(): Promise<null> {
    return null;
  }
}

class OpenAiCompatibleAdapter implements LlmAdapter {
  readonly name = 'openai-compatible';

  async complete(messages: LlmMessage[], timeoutMs = 15000): Promise<string | null> {
    const apiKey = env.LLM_API_KEY;
    if (!apiKey) {
      logger.warn('LLM provider configured but LLM_API_KEY is empty; falling back');
      return null;
    }

    const baseUrl = (env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: env.LLM_MODEL || 'gpt-4o-mini',
          messages,
          temperature: 0.2,
          max_tokens: 500,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        logger.error({ status: response.status }, 'LLM provider returned an error');
        return null;
      }

      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return json.choices?.[0]?.message?.content?.trim() ?? null;
    } catch (err) {
      logger.warn({ err }, 'LLM call failed; using deterministic fallback');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

let adapter: LlmAdapter | null = null;

export function getLlmAdapter(): LlmAdapter {
  if (!adapter) {
    const provider = env.LLM_PROVIDER.toLowerCase();
    if (provider === 'none' || provider === '') {
      adapter = new NoOpAdapter();
    } else if (provider === 'openai' || provider === 'openai-compatible') {
      adapter = new OpenAiCompatibleAdapter();
    } else {
      logger.warn({ provider }, 'Unknown LLM_PROVIDER; using deterministic fallback');
      adapter = new NoOpAdapter();
    }
  }
  return adapter;
}