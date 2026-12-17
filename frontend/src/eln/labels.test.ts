import { expect, test } from 'vitest'
import { elnSettingsOf } from './elnSettings'
import { EXPERIMENT_STATUSES, statusChoices, statusLabel } from './labels'
import { LIST_VIEW, NOTEBOOK_VIEW, NOTEBOOKS_VIEW, notebookViewUrl, TRASH_VIEW, VIEW_PARAM } from './views'

test('four statuses; once out of Draft an experiment does not go back to it', () => {
  expect(EXPERIMENT_STATUSES).toEqual(['draft', 'in_progress', 'completed', 'discarded'])
  expect(statusChoices('draft')).toEqual(['draft', 'in_progress', 'completed', 'discarded'])
  expect(statusChoices('in_progress')).toEqual(['in_progress', 'completed', 'discarded'])
  expect(statusLabel('in_progress')).toBe('In progress')
  expect(statusLabel('planned')).toBe('Unknown status')
  expect(statusLabel(null)).toBe('Unknown status')
})

test('the ELN settings of a user over the defaults; the views of the lab-book page', () => {
  expect(elnSettingsOf(null)).toEqual({ dashboard_size: 20, closed_sections: [] })
  expect(elnSettingsOf({ eln_settings: { dashboard_size: 50 } })).toEqual({ dashboard_size: 50, closed_sections: [] })
  expect(VIEW_PARAM).toBe('view')
  expect([TRASH_VIEW, LIST_VIEW, NOTEBOOKS_VIEW, NOTEBOOK_VIEW]).toEqual(['trash', 'list', 'labbooks', 'labbook'])
  expect(notebookViewUrl('A B')).toBe('/eln?view=labbook&notebook=A%20B')
})
