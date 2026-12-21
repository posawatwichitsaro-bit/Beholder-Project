import { useEffect } from 'react'
import { quotaFullText } from '../../../shared/storage.ts'

const eventName = 'beholder:open-storage'

/** Under an upload error that says the quota is full: a link to the page where files are deleted or made smaller. */
export function StorageLink({ message }: { message: string }) {
  if (!message.includes(quotaFullText)) return null
  return <button type="button" className="storage-link" onClick={() => window.dispatchEvent(new Event(eventName))}>เปิดพื้นที่ของฉัน</button>
}

/** The table opens the page wherever the link was pressed. */
export function useOpenStorageRequests(open: () => void) {
  useEffect(() => {
    window.addEventListener(eventName, open)
    return () => window.removeEventListener(eventName, open)
  })
}
