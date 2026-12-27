// Reads a business card photo with Claude (vision + structured output). Used by
// the server (its own key) and by the browser build (the key from the AI agent page).

import type Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { CARD_MODEL, CARD_SYSTEM, cardPrompt, cardSchema, toCardReading, type CardImage, type CardReading, type CategoryHint } from './cards.ts';

export class CardReadError extends Error {
  code: 'refused' | 'cut_off' | 'no_answer';
  constructor(code: CardReadError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** The last text block of the answer as JSON (null if there is none or it does not parse). */
function answerJson(content: { type: string; text?: string }[]): unknown {
  const last = [...content].reverse().find((b) => b.type === 'text' && typeof b.text === 'string');
  if (!last?.text) return null;
  try {
    return JSON.parse(last.text);
  } catch {
    return null;
  }
}

export async function readCard(o: {
  client: Anthropic;
  images: CardImage[];
  categories: CategoryHint[];
  model?: string;
  signal?: AbortSignal;
}): Promise<CardReading> {
  const model = o.model ?? CARD_MODEL;
  const keys = o.categories.map((c) => c.key);
  const content: BetaContentBlockParam[] = [
    ...o.images.slice(0, 2).map((img) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: img.media_type, data: img.data } })),
    { type: 'text', text: cardPrompt(o.categories) },
  ];
  // Server-side fallback if a safety classifier declines (not offered for Haiku).
  const fallback = model.startsWith('claude-haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };
  // Output that never matches the schema comes back as a stop reason: one more try.
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await o.client.beta.messages.create(
      {
        model,
        max_tokens: 8000,
        system: CARD_SYSTEM,
        messages: [{ role: 'user', content }],
        // Reading a card is a simple task: little thinking, quick answer.
        output_config: { effort: 'low', format: { type: 'json_schema', schema: cardSchema(keys) } },
        ...fallback,
      },
      { signal: o.signal },
    );
    const stop = res.stop_reason as string;
    if (stop === 'refusal') throw new CardReadError('refused', 'Claude declined to read this photo');
    if (stop === 'max_tokens') throw new CardReadError('cut_off', 'The answer was cut off');
    if (stop === 'schema_enforcement_failed') continue;
    const json = answerJson(res.content as { type: string; text?: string }[]);
    if (json) return toCardReading(json, res.model ?? model, keys);
  }
  throw new CardReadError('no_answer', 'Claude did not return the card details');
}
