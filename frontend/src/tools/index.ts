import { bioTools } from './bio'
import { chemTools } from './chem'
import { fitTools } from './fits'
import { tableTools } from './tables'
import type { Tool } from './types'

export const TOOLS: Tool[] = [...chemTools, ...fitTools, ...bioTools, ...tableTools]
export const CATEGORIES = [...new Set(TOOLS.map((t) => t.category))]
export type { Tool } from './types'
