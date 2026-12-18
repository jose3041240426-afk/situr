export interface ConfiguracionPublica {
  supabaseUrl: string
  supabaseAnonKey: string
  vapidPublicKey: string
}

export function configuracionPublica(): ConfiguracionPublica {
  const runtime = typeof window !== 'undefined' ? window.__SITUR_CONFIG__ : undefined

  return {
    supabaseUrl: runtime?.supabaseUrl || import.meta.env.VITE_SUPABASE_URL || '',
    supabaseAnonKey: runtime?.supabaseAnonKey || import.meta.env.VITE_SUPABASE_ANON_KEY || '',
    vapidPublicKey: runtime?.vapidPublicKey || import.meta.env.VITE_VAPID_PUBLIC_KEY || '',
  }
}