import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AiConfigurationError,
  AiProviderError,
  AiTimeoutError,
} from '@/lib/ai/client';
import { AiParseError, parseBriefWithAI } from '@/lib/ai/parse-brief';
import { PricingError } from '@/lib/pricing';

const ENV_KEYS = ['AI_API_KEY', 'AI_PROVIDER', 'AI_MODEL', 'AI_BASE_URL'] as const;

describe('server-only AI brief parsing', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    vi.unstubAllGlobals();
  });

  it('throws AiConfigurationError (503) when AI_API_KEY is missing or blank', async () => {
    await expect(
      parseBriefWithAI({ rawBrief: 'Build a landing page for $1,000 in 2 phases.' })
    ).rejects.toMatchObject({
      name: 'AiConfigurationError',
      status: 503,
    });

    process.env.AI_API_KEY = '   ';
    await expect(
      parseBriefWithAI({ rawBrief: 'Build a landing page for $1,000 in 2 phases.' })
    ).rejects.toBeInstanceOf(AiConfigurationError);
  });

  it('routes Gemini keys (AIza...) to generateContent with x-goog-api-key and parses markdown-fenced JSON', async () => {
    process.env.AI_API_KEY = 'AIzaTestGeminiKey0001';

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: [
                      '```json',
                      JSON.stringify({
                        title: 'Acme Portal Build',
                        clientName: 'Acme Logistics',
                        clientEmail: 'ops@acmelogistics.com',
                        aiSummary: 'Three-stage portal build.',
                        currency: 'USD',
                        totalAmountMinor: 99999999,
                        milestones: [
                          {
                            title: 'Discovery',
                            deliverableSummary: 'Wireframes and architecture',
                            dueDays: 7,
                            proposedMajorAmount: 19.99,
                          },
                          {
                            title: 'Build',
                            deliverableSummary: 'Core portal delivery',
                            dueDays: 14,
                            proposedMajorAmount: '100.50',
                          },
                        ],
                      }),
                      '```',
                    ].join('\n'),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const draft = await parseBriefWithAI({
      rawBrief: 'Acme Logistics needs discovery ($19.99) and build ($100.50).',
      preferredCurrency: 'USD',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('generativelanguage.googleapis.com');
    expect(url).toContain(':generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'AIzaTestGeminiKey0001'
    );
    expect(init.signal).toBeInstanceOf(AbortSignal);

    expect(draft.aiProvider).toBe('gemini');
    expect(draft.currency).toBe('USD');
    expect(draft.milestones).toHaveLength(2);
    expect(draft.milestones[0]).toMatchObject({
      sequenceOrder: 1,
      amountMinor: 1999,
      currency: 'USD',
    });
    expect(draft.milestones[1]).toMatchObject({
      sequenceOrder: 2,
      amountMinor: 10050,
      currency: 'USD',
    });
    // Server ignores hallucinated totalAmountMinor (99999999) and computes exact sum
    expect(draft.totalAmountMinor).toBe(12049);
  });

  it('routes Google AI Studio keys (AQ....) to Gemini generateContent with x-goog-api-key', async () => {
    process.env.AI_API_KEY = 'AQ.TestGoogleStudioKey0001';

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: 'Studio AQ Brief',
                      clientName: 'PayBridge Lagos',
                      clientEmail: null,
                      aiSummary: 'NGN dashboard build.',
                      currency: 'NGN',
                      milestones: [
                        {
                          title: 'Phase 1',
                          deliverableSummary: 'Core build',
                          dueDays: 7,
                          proposedMajorAmount: 500000,
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const draft = await parseBriefWithAI({
      rawBrief: 'PayBridge Lagos NGN dashboard for ₦500,000.',
      preferredCurrency: 'NGN',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('generativelanguage.googleapis.com');
    expect(url).toContain('gemini-3.5-flash-lite:generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'AQ.TestGoogleStudioKey0001'
    );
    expect(draft.aiProvider).toBe('gemini');
    expect(draft.totalAmountMinor).toBe(50_000_000);
  });

  it('routes Anthropic keys (sk-ant-...) to /messages with x-api-key and enforces preferredCurrency', async () => {
    process.env.AI_API_KEY = 'sk-ant-test-key-0001';

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                title: 'PayBridge Merchant App',
                clientName: 'PayBridge Lagos',
                clientEmail: '',
                aiSummary: 'NGN dashboard build.',
                currency: 'USD', // LLM tried USD, should be overridden by preferredCurrency NGN
                milestones: [
                  {
                    title: 'Kickoff',
                    deliverableSummary: 'Specs & UI',
                    dueDays: 5,
                    proposedMajorAmount: 500000,
                  },
                  {
                    title: 'Launch',
                    deliverableSummary: 'Deployment',
                    dueDays: null,
                    proposedMajorAmount: 400000,
                  },
                ],
              }),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const draft = await parseBriefWithAI({
      rawBrief: 'PayBridge Lagos NGN build: 500k kickoff and 400k launch.',
      preferredCurrency: 'NGN',
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(
      'sk-ant-test-key-0001'
    );
    expect((init.headers as Record<string, string>)['anthropic-version']).toBe(
      '2023-06-01'
    );
    expect(JSON.parse(String(init.body)).max_tokens).toBe(4096);

    expect(draft.aiProvider).toBe('anthropic');
    expect(draft.currency).toBe('NGN');
    expect(draft.clientEmail).toBeNull();
    expect(draft.totalAmountMinor).toBe(90_000_000);
  });

  it('routes OpenAI keys (sk-...) and honors custom AI_BASE_URL', async () => {
    process.env.AI_API_KEY = 'sk-test-openai-0001';
    process.env.AI_BASE_URL = 'https://proxy.example.test/v1/';
    process.env.AI_MODEL = 'gpt-4.1-mini';

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'Design System Audit',
                  clientName: 'Studio North',
                  aiSummary: 'Single-phase audit.',
                  currency: 'USD',
                  milestones: [
                    {
                      title: 'Audit Report',
                      deliverableSummary: 'Full WCAG and token review',
                      proposedMajorAmount: 750,
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const draft = await parseBriefWithAI({
      rawBrief: 'Studio North wants a $750 design system audit.',
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://proxy.example.test/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-test-openai-0001'
    );
    expect(draft.aiProvider).toBe('openai');
    expect(draft.aiModel).toBe('gpt-4.1-mini');
    expect(draft.totalAmountMinor).toBe(75_000);
  });

  it('maps timeouts, provider HTTP failures, malformed JSON, and invalid LLM pricing cleanly without leaking keys', async () => {
    process.env.AI_API_KEY = 'sk-secret-must-never-leak';

    // Timeout
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      })
    );
    await expect(
      parseBriefWithAI({ rawBrief: 'Valid brief text for timeout test.' })
    ).rejects.toBeInstanceOf(AiTimeoutError);

    // Provider 500 error (must not leak API key)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Upstream failure', { status: 500 }))
    );
    try {
      await parseBriefWithAI({ rawBrief: 'Valid brief text for 500 test.' });
      expect.unreachable('Expected AiProviderError');
    } catch (error) {
      expect(error).toBeInstanceOf(AiProviderError);
      expect((error as Error).message).not.toContain('sk-secret-must-never-leak');
    }

    // Malformed JSON -> AiParseError (422)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'not json at all' } }],
          }),
          { status: 200 }
        )
      )
    );
    await expect(
      parseBriefWithAI({ rawBrief: 'Valid brief text for malformed json.' })
    ).rejects.toBeInstanceOf(AiParseError);

    // Below minimum amount from LLM -> PricingError
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Tiny',
                    clientName: 'Tiny Client',
                    aiSummary: 'Too cheap.',
                    currency: 'USD',
                    milestones: [
                      {
                        title: 'Micro',
                        deliverableSummary: 'Micro task',
                        proposedMajorAmount: 0.1,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        )
      )
    );
    await expect(
      parseBriefWithAI({ rawBrief: 'Tiny client project for 10 cents.' })
    ).rejects.toBeInstanceOf(PricingError);
  });

  it('parses valid JSON containing embedded markdown code fences inside deliverableSummary', async () => {
    process.env.AI_API_KEY = 'sk-test-openai-fences-0001';
    const embeddedSnippet = 'Provide snippet:\n```ts\nconsole.log(1);\n```';

    const payloadJson = JSON.stringify({
      title: 'SDK Docs & Snippet Delivery',
      clientName: 'DevTools Co',
      clientEmail: 'eng@devtools.example',
      aiSummary: 'Deliver SDK guide with TypeScript snippet.',
      currency: 'USD',
      milestones: [
        {
          title: 'TypeScript Snippet',
          deliverableSummary: embeddedSnippet,
          dueDays: 5,
          proposedMajorAmount: 500,
        },
      ],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: payloadJson } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const rawDraft = await parseBriefWithAI({
      rawBrief: 'DevTools Co needs a TypeScript SDK snippet milestone for $500.',
      preferredCurrency: 'USD',
    });
    expect(rawDraft.milestones[0]?.deliverableSummary).toBe(embeddedSnippet);
    expect(rawDraft.totalAmountMinor).toBe(50_000);

    // Also handle outer markdown fence wrapping JSON that itself contains an inner fence
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: ['```json', payloadJson, '```'].join('\n'),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const fencedDraft = await parseBriefWithAI({
      rawBrief: 'DevTools Co needs a TypeScript SDK snippet milestone for $500.',
      preferredCurrency: 'USD',
    });
    expect(fencedDraft.milestones[0]?.deliverableSummary).toBe(embeddedSnippet);
    expect(fencedDraft.totalAmountMinor).toBe(50_000);
  });

  it('rejects explicit milestone currency mismatch with PricingError even when preferredCurrency is set', async () => {
    process.env.AI_API_KEY = 'sk-test-openai-mismatch-0001';

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Cross-Currency Mismatch',
                    clientName: 'Mismatch Client',
                    aiSummary: 'Conflicting milestone currency.',
                    currency: 'USD',
                    milestones: [
                      {
                        title: 'NGN Milestone',
                        deliverableSummary: 'Explicitly tagged NGN',
                        proposedMajorAmount: 500000,
                        currency: 'NGN',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    await expect(
      parseBriefWithAI({
        rawBrief: 'Mismatch Client brief with $500k or ₦500k ambiguity.',
        preferredCurrency: 'USD',
      })
    ).rejects.toMatchObject({
      name: 'PricingError',
      code: 'CURRENCY_MISMATCH',
      status: 400,
    });
  });

  it('maps mid-stream response.json() timeout errors to AiTimeoutError (504)', async () => {
    process.env.AI_API_KEY = 'sk-test-openai-stream-timeout';

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          const err = new Error('Body read timed out');
          err.name = 'TimeoutError';
          throw err;
        },
      }))
    );

    await expect(
      parseBriefWithAI({
        rawBrief: 'Valid brief text for mid-stream body timeout verification.',
      })
    ).rejects.toBeInstanceOf(AiTimeoutError);
  });
});
