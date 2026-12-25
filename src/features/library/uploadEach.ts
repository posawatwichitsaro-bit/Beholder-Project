/**
 * Send several picked files one by one, telling how far it is. A file that fails does not stop the rest;
 * the answer names the ones that did, or is empty.
 */
export async function uploadEach(files: File[], tell: (progress: string) => void, send: (file: File) => Promise<unknown>) {
  const failed: string[] = []
  for (const [index, file] of files.entries()) {
    tell('กำลังอัปโหลด ' + (index + 1) + '/' + files.length)
    try { await send(file) } catch (problem) { failed.push(file.name + ': ' + (problem as Error).message) }
  }
  const done = files.length - failed.length
  tell(done ? 'อัปโหลดแล้ว ' + done + ' รูป' : '')
  return failed.join(' · ')
}
