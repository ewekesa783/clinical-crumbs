import { Capacitor, registerPlugin } from '@capacitor/core'

interface WritableFile {
  write(data: Blob | Uint8Array): Promise<void>
  close(): Promise<void>
  abort?: () => Promise<void>
}

export interface SaveFileHandle {
  createWritable(): Promise<WritableFile>
}

interface SavePickerWindow extends Window {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types?: Array<{
      description: string
      accept: Record<string, string[]>
    }>
  }) => Promise<SaveFileHandle>
}

interface NativeFileSaverPlugin {
  createDocument(options: { fileName: string }): Promise<{ uri: string }>
  writeChunk(options: { data: string }): Promise<void>
  finishWrite(): Promise<{ saved: boolean; uri: string }>
  cancelWrite(): Promise<void>
}

const NativeFileSaver =
  registerPlugin<NativeFileSaverPlugin>('NativeFileSaver')

const ANDROID_CHUNK_SIZE = 48 * 1024

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''

  for (let offset = 0; offset < bytes.length; offset += 0x6000) {
    const chunk = bytes.subarray(
      offset,
      Math.min(offset + 0x6000, bytes.length),
    )
    binary += String.fromCharCode(...chunk)
  }

  return btoa(binary)
}

function isAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
}

async function createAndroidSaveHandle(
  fileName: string,
): Promise<SaveFileHandle> {
  try {
    await NativeFileSaver.createDocument({ fileName })
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String(error.code)
        : ''

    if (code === 'SAVE_CANCELLED') {
      throw new DOMException('The save operation was cancelled.', 'AbortError')
    }

    throw error
  }

  let finished = false

  return {
    async createWritable() {
      return {
        async write(data) {
          if (finished) {
            throw new Error('The backup destination is already closed.')
          }

          const bytes =
            data instanceof Blob
              ? new Uint8Array(await data.arrayBuffer())
              : data

          for (
            let offset = 0;
            offset < bytes.length;
            offset += ANDROID_CHUNK_SIZE
          ) {
            const chunk = bytes.subarray(
              offset,
              Math.min(offset + ANDROID_CHUNK_SIZE, bytes.length),
            )

            await NativeFileSaver.writeChunk({
              data: encodeBase64(chunk),
            })
          }
        },

        async close() {
          if (finished) return

          await NativeFileSaver.finishWrite()
          finished = true
        },

        async abort() {
          if (finished) return

          await NativeFileSaver.cancelWrite()
          finished = true
        },
      }
    },
  }
}

export async function requestSaveFile(
  fileName: string,
): Promise<SaveFileHandle | null> {
  if (!fileName.trim()) {
    throw new Error('A download filename is required.')
  }

  if (isAndroid()) {
    return createAndroidSaveHandle(fileName)
  }

  const picker = (window as SavePickerWindow).showSaveFilePicker

  if (!picker) {
    return null
  }

  return picker.call(window, {
    suggestedName: fileName,
    types: [
      {
        description: 'ZIP archive',
        accept: {
          'application/zip': ['.zip'],
        },
      },
    ],
  })
}

export async function downloadBlob(
  blob: Blob,
  fileName: string,
  saveDestination?: SaveFileHandle | null,
): Promise<void> {
  if (!fileName.trim()) {
    throw new Error('A download filename is required.')
  }

  const destination =
    saveDestination ?? (isAndroid() ? await requestSaveFile(fileName) : null)

  if (destination) {
    const writable = await destination.createWritable()

    try {
      await writable.write(blob)
      await writable.close()
    } catch (error) {
      try {
        await writable.abort?.()
      } catch {
        // Preserve the original write error.
      }
      throw error
    }

    return
  }

  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')

  link.href = url
  link.download = fileName
  link.style.display = 'none'

  document.body.appendChild(link)
  link.click()
  link.remove()

  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
