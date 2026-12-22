/** Remembers that the page has reloaded itself because a page file was missing, so that it can never loop. */
export const CHUNK_RELOAD_STORAGE_KEY = 'callahead.chunkReloaded.v1'

/** A page file has loaded, so the next missing one (after another new version) may reload once again. */
export function clearChunkReload(): void {
  try {
    sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY)
  } catch {
    // Without storage the page never reloads by itself.
  }
}
