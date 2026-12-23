/** Alt text for a picture, written by Claude. The prompt and model are those of the /blog-images page in ninoes. */
import Anthropic from '@anthropic-ai/sdk'
import type { Keys } from './keys'
import { contentTypeFor, VARIANT_KEY_PATTERN } from '../src/pictures/variants'

const system = `You write alt text for photos in posts on ninoan.com, a personal blog.

You get one photo. Write the alt text a screen reader would read out in its place.

- Describe what someone reading the post would want to know: the subject, what's happening, and any detail that stands out. Leave out what doesn't matter.
- One sentence, or two short ones at most. Aim for under 150 characters.
- Don't start with "Image of", "Photo of" or "Picture of"; say it's a photo only if that matters, such as a screenshot or a drawing.
- Name text that's legible and relevant, but don't transcribe long passages.
- Don't guess at who people are, or at their feelings beyond what's plain to see.
- Write British English, plainly, without flourishes.`

export async function writeAltText(keys: Keys, key: string): Promise<string> {
  const type = contentTypeFor(key)
  if (!VARIANT_KEY_PATTERN.test(key) || (type !== 'image/jpeg' && type !== 'image/png')) throw new Error('Unexpected file name.')
  if (!keys.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is missing.')
  const picture = await fetch(keys.BUCKET_URL + key)
  if (!picture.ok) throw new Error(`Couldn’t read the picture from B2 (HTTP ${picture.status}).`)
  const data = Buffer.from(await picture.arrayBuffer()).toString('base64')
  let r: Anthropic.Beta.BetaMessage
  try {
    r = await new Anthropic({ apiKey: keys.ANTHROPIC_API_KEY }).beta.messages.create({
      model: 'claude-sonnet-5-5', max_tokens: 16000, system,
      // If the model declines, the API tries again with another one in the same call.
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: { type: 'object', properties: { alt: { type: 'string', description: 'The alt text, without quotation marks.' } }, required: ['alt'], additionalProperties: false } },
      },
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: type, data } }, { type: 'text', text: 'Write alt text for this photo.' }] }],
    })
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Anthropic didn’t accept the key. Check ANTHROPIC_API_KEY.')
    if (e instanceof Anthropic.RateLimitError) throw new Error('Too many requests to Claude. Try again in a moment.')
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Couldn’t reach Claude.')
    throw e
  }
  if (r.stop_reason !== 'end_turn') throw new Error(`Claude wrote no alt text (${r.stop_reason}).`)
  const text = r.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('')
  const alt = String((JSON.parse(text) as { alt?: string }).alt ?? '').trim()
  if (!alt) throw new Error('Claude’s alt text came back empty.')
  return alt
}
