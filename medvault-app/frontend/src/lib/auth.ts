import { supabase } from './supabase'
import { Capacitor } from '@capacitor/core'
import { Browser } from '@capacitor/browser'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'

function getClient() {
  if (!supabase) {
    throw new Error('Online account services are not configured.')
  }

  return supabase
}

export const androidAuthCallbackUrl = import.meta.env.VITE_ADMIN_MODE === 'true'
  ? 'clinicalcrumbs-admin://login-callback/'
  : 'clinicalcrumbs://login-callback/'

export const auth = {
  get currentUser() {
    return supabase?.auth.getUser()
  },

  onStateChange(
    callback: (
      event: AuthChangeEvent,
      session: Session | null,
    ) => void | Promise<void>,
  ) {
    return getClient().auth.onAuthStateChange(callback)
  },

  async signIn(email: string, password: string) {
    return getClient().auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    })
  },

  async signUp(email: string, password: string) {
    return getClient().auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: {
        emailRedirectTo: window.location.origin,
      },
    })
  },

  async signInWithGoogle() {
    const isAndroid =
      Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'

    if (isAndroid) {
      const result = await getClient().auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: androidAuthCallbackUrl,
          skipBrowserRedirect: true,
        },
      })

      if (result.error || !result.data.url) return result

      await Browser.open({ url: result.data.url })
      return result
    }

    return getClient().auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/index.html`,
      },
    })
  },

  async resetPassword(email: string) {
    return getClient().auth.resetPasswordForEmail(
      email.trim().toLowerCase(),
      { redirectTo: window.location.origin },
    )
  },

  async signOut() {
    return getClient().auth.signOut()
  },
}
