import { Router } from 'express'
import { getKey } from '../settings.js'
import { call, readError } from '../http.js'

export const sanitize = Router()

/**
 * Prompt sanitizer + improver. A rewrite is a text call, not an image
 * generation, but it goes through OpenRouter the same way — so it can run on
 * whatever text model the user picks — defaults to a DeepSeek model via
 * OpenRouter. The model can be overridden per request, or globally through the
 * SANITIZE_MODEL env var.
 */
const DEFAULT_MODEL = process.env.SANITIZE_MODEL || '~deepseek/deepseek-v4-flash-latest'
const BASE = 'https://openrouter.ai/api/v1'
const MAX_PROMPT = 8000

// OpenRouter's app attribution, sent with the request — mirror of
// providers/openrouter/images.js attribution().
const attribution = () => ({
  'HTTP-Referer': process.env.OPENROUTER_APP_URL || 'http://localhost:5180',
  'X-Title': process.env.OPENROUTER_APP_TITLE || 'Atelier-1111',
})

const COMMON_TERMS = `Take the user's prompt and return one clean, safe, generation-ready prompt that:
- KEEPS the intended subject, scene, action, style and composition;
- REMOVES any ambiguity and fills real gaps, not invented ones: name concrete lighting, mood, palette, camera angle and framing, and any objects, people and their relationships already implied;
- does not add people, characters, objects or a setting the user never mentioned;
- removes or rephrases anything generation providers penalise or reject: real people in compromising states, gore, hate, explicit sexual content, harmful or illegal acts, policy-violating terms;
- removes stale or formulaic phrases ("no watermarks", "high quality", "4k", "better with every iteration");
- expresses everything in concrete visual terms an image/video model acts on; avoid negations and abstract or meta language ("should be", "make sure");
- returns a single paragraph of plain English prose. No quotes, no commentary, no markup.`

// Video adds time: what moves, how the camera behaves, pacing, duration-safe detail.
const VIDEO_TERMS = `
This is for VIDEO generation, so also:
- state what moves and how, and the pacing over the clip's short duration;
- direct the camera: framing, angle, movement (pan, tilt, dolly, push-in, handheld), and cuts only if a cut is meaningful;
- describe the start and end states of any motion so the model knows the before and after;
- keep it to what can actually be shown in a short clip; do not narrate sound, dialogue or events that need more than a few seconds.`

const systemPrompt = (kind) =>
  (kind === 'video' ? `You improve prompts for a video generation app. ` : `You improve prompts for an image generation app. `) +
  COMMON_TERMS +
  (kind === 'video' ? VIDEO_TERMS : '')

sanitize.post('/sanitize', async (req, res) => {
  const prompt = String(req.body?.prompt ?? '').trim()
  if (!prompt) return res.status(400).json({ error: 'Prompt is empty.' })
  if (prompt.length > MAX_PROMPT) {
    return res.status(400).json({ error: `Prompt is too long — ${MAX_PROMPT} characters max.` })
  }

  const key = getKey()
  if (!key) {
    return res.status(401).json({ error: 'No API key. Open Settings and add your OpenRouter key.' })
  }

  const kind = req.body?.kind === 'video' ? 'video' : 'image'
  const model = String(req.body?.model || DEFAULT_MODEL).trim()
  if (!model) return res.status(400).json({ error: 'No model to sanitize with.' })

  try {
    const resUpstream = await call(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...attribution() },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt(kind) },
          { role: 'user', content: prompt },
        ],
        temperature: 0.6,
        max_tokens: 1500,
      }),
    })
    if (!resUpstream.ok) {
      throw Object.assign(new Error(await readError(resUpstream)), { status: resUpstream.status })
    }
    const data = await resUpstream.json()
    const sanitized = data?.choices?.[0]?.message?.content?.trim()
    if (!sanitized) {
      return res.status(502).json({ error: 'The model returned an empty rewrite.' })
    }
    res.json({ sanitized, model })
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message })
  }
})
