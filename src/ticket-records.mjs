import { readTickets } from './storage.mjs'
import { ticketKind } from './productivity.mjs'
import { planningEntry, requirementType } from './spec-schema.mjs'

// Apply identical defaults to older records before the engine, CLI or Web
// interprets them. Storage supplies creation order, with the ID as tie-breaker.
export function ticketRecords(store) {
  return readTickets(store).map(item => {
    const kind = ticketKind(item.kind)
    const type = requirementType(item.type, kind)
    return { ...item, kind, type, entry: planningEntry(type, item.entry) }
  })
}
