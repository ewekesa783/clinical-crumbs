import { databasePromise } from './database'
export interface DeviceIdentity {
  deviceId: string
}

const STORE_NAME = 'device_identity'
const IDENTITY_KEY = 'installation'

export class IndexedDbDeviceIdentityRepository {
  private identityPromise: Promise<DeviceIdentity> | null = null

  getOrCreate(): Promise<DeviceIdentity> {
    this.identityPromise ??= this.loadOrCreate().catch((error) => {
      this.identityPromise = null
      throw error
    })

    return this.identityPromise
  }

  private async loadOrCreate(): Promise<DeviceIdentity> {
    const database = await databasePromise
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    const store = transaction.objectStore(STORE_NAME)

    let deviceId = await store.get(IDENTITY_KEY) as string | undefined

    if (!deviceId?.trim()) {
      if (!globalThis.crypto?.randomUUID) {
        throw new Error('Secure browser UUID generation is unavailable.')
      }

      deviceId = globalThis.crypto.randomUUID()
      await store.put(deviceId, IDENTITY_KEY)
    }

    await transaction.done

    return { deviceId }
  }
}

export const deviceIdentityRepository =
  new IndexedDbDeviceIdentityRepository()
