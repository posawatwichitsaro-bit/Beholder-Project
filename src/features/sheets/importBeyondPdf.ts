import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { extractBeyondFields, maxImportBytes, parseBeyondFields, readBeyondFields } from '../../../shared/dndBeyond.ts'

/** The form fields of a PDF, read in this browser: the file itself is never uploaded. */
async function pdfFields(file: File) {
  if (file.size > maxImportBytes) throw new Error('รองรับ PDF ขนาดไม่เกิน 20 MB')
  GlobalWorkerOptions.workerSrc = workerUrl
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 })
  try {
    const document = await task.promise.catch(() => { throw new Error('เปิดไฟล์นี้เป็น PDF ไม่ได้') })
    return await extractBeyondFields(document)
  } finally { await task.destroy() }
}

/** A new sheet from a PDF. */
export const importBeyondPdf = async (file: File) => parseBeyondFields(await pdfFields(file))
/** What a PDF says for certain, to update a sheet that is already in play. */
export const readBeyondPdf = async (file: File) => readBeyondFields(await pdfFields(file))
