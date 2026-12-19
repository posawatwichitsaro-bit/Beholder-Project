import { create } from 'zustand'
import type { LogEntry } from '../../shared/model.ts'
import { commandId } from '../lib/api.ts'
import type { Send } from './useCommand.ts'

/**
 * 0.32.2: chat lines this seat sent that the table has not shown yet. A line leaves the message box at once and waits
 * here as "กำลังส่ง…"; if it cannot be sent it stays as "ส่งไม่สำเร็จ" with a retry, so a slow or failed reply never
 * loses it. Each line keeps one commandId: a retry is the same command, which the server answers from its receipt
 * if the first try did land, and the log line it made carries that id, so the line is never shown twice.
 */
export type OutgoingChat = { id: string; roomId: string; text: string; to?: string; failed: boolean }

type Outbox = {
  lines: OutgoingChat[]
  put: (line: OutgoingChat) => void
  mark: (id: string, failed: boolean) => void
  drop: (id: string) => void
}

export const useChatOutbox = create<Outbox>()(set => ({
  lines: [],
  put: line => set(state => ({ lines: [...state.lines.filter(item => item.id !== line.id), line] })),
  mark: (id, failed) => set(state => ({ lines: state.lines.map(item => item.id === id ? { ...item, failed } : item) })),
  drop: id => set(state => ({ lines: state.lines.filter(item => item.id !== id) }))
}))

async function deliver(send: Send, line: OutgoingChat) {
  const outbox = useChatOutbox.getState()
  outbox.mark(line.id, false)
  const ok = await send({ type: 'chat', text: line.text, ...(line.to ? { to: line.to } : {}), commandId: line.id })
  if (ok) outbox.drop(line.id)
  else outbox.mark(line.id, true)
  return ok
}

/** Send a chat line through the outbox; it shows as sending until the table has it. */
export function sendChat(send: Send, roomId: string, text: string, to?: string) {
  const line: OutgoingChat = { id: commandId(), roomId, text, ...(to ? { to } : {}), failed: false }
  useChatOutbox.getState().put(line)
  return deliver(send, line)
}

/** Send a line that failed once more, as the same command. */
export function retryChat(send: Send, id: string) {
  const line = useChatOutbox.getState().lines.find(item => item.id === id)
  return line ? deliver(send, line) : Promise.resolve(false)
}

/** This room's lines still waiting: any the log already holds (pushed before the reply came) are not shown again. */
export function waitingLines(lines: OutgoingChat[], roomId: string, log: LogEntry[]) {
  const shown = new Set(log.map(entry => entry.id))
  return lines.filter(line => line.roomId === roomId && !shown.has(line.id))
}
