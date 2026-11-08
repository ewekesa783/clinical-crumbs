import { supabase } from '../supabase'
import { deviceIdentityRepository } from './device-identity'

export interface RegisteredDevice {
  deviceId: string
}

export async function registerCurrentDevice(): Promise<RegisteredDevice> {
  if (!supabase) {
    throw new Error('Online account services are not configured.')
  }

  const { data: { user }, error: userError } = await supabase.auth.getUser()

  if (userError) throw userError
  if (!user) {
    throw new Error('Sign in before registering this device.')
  }

  const identity = await deviceIdentityRepository.getOrCreate()

  const { error } = await supabase.rpc('register_user_device', {
    p_device_uuid: identity.deviceId,
    p_device_name: 'Clinical Crumbs Web',
    p_platform: 'web',
  })

  if (error) throw error

  return { deviceId: identity.deviceId }
}
