import { PreferencesSchema } from '@callahead/contract'
import type { Env } from '../env'
import { input, iso } from './common'

const defaults = { needs: [], spokenLang: null, readingLang: 'en-GB', textSize: 'standard', contrast: 'standard' }

export async function preferences(env: Env, user: string, demoSession: string | null, body?: unknown) {
  // Judges share the account, never their preferences.
  if (demoSession) {
    if (body !== undefined) {
      const data = input(PreferencesSchema, body)
      await env.DB.prepare('UPDATE sessions SET demo_preferences=? WHERE id_hash=?')
        .bind(JSON.stringify(data), demoSession).run()
      return Response.json(data)
    }
    const saved = await env.DB.prepare('SELECT demo_preferences FROM sessions WHERE id_hash=?')
      .bind(demoSession).first<string>('demo_preferences')
    return Response.json(PreferencesSchema.parse(saved ? JSON.parse(saved) : defaults))
  }
  if (body !== undefined) {
    const data = input(PreferencesSchema, body)
    await env.DB.prepare(`INSERT INTO preferences(user_id,needs_json,spoken_lang,reading_lang,text_size,contrast,updated_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET needs_json=excluded.needs_json,
      spoken_lang=excluded.spoken_lang,reading_lang=excluded.reading_lang,text_size=excluded.text_size,
      contrast=excluded.contrast,updated_at=excluded.updated_at`)
      .bind(user, JSON.stringify(data.needs), data.spokenLang, data.readingLang, data.textSize, data.contrast, iso()).run()
    return Response.json(data)
  }
  const row = await env.DB.prepare(`SELECT needs_json,spoken_lang AS spokenLang,reading_lang AS readingLang,
    text_size AS textSize,contrast FROM preferences WHERE user_id=?`).bind(user).first<{ needs_json: string }>()
  return Response.json(PreferencesSchema.parse(row ? { ...row, needs: JSON.parse(row.needs_json) } : defaults))
}
