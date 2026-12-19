import '../../labbook/tests/matchers'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'

import { post } from '../../../../api/client'
import SpeciesNote, { isMultiFragment } from '../SpeciesNote'

vi.mock('../../../../api/client', async (orig) => ({ ...(await orig<object>()), post: vi.fn() }))
const mocked = vi.mocked(post)

const show = (smiles: string) => render(
  <QueryClientProvider client={new QueryClient()}><SpeciesNote smiles={smiles} /></QueryClientProvider>,
)

beforeEach(() => mocked.mockReset())

test('only a species of several fragments is described', () => {
  expect(isMultiFragment('Nc1ccccc1.[Cl-]')).toBe(true)
  expect(isMultiFragment('CCO')).toBe(false)
  expect(isMultiFragment('[Na+]')).toBe(false)
  expect(isMultiFragment('C[N+](C)(C)C.[Br-]')).toBe(true)
  show('CCO')
  expect(mocked).not.toHaveBeenCalled()
})

test('a balanced salt shows what it is made of, no warning', async () => {
  mocked.mockResolvedValue({ smiles: 'x', display: '[C6H8N]+ Cl−', formula: 'C6H8ClN', mw: 129.59, charge: 0, balanced: true, warning: '', is_salt: true })
  show('[NH3+]c1ccccc1.[Cl-]')
  expect(await screen.findByText('[C6H8N]+ Cl−')).toBeInTheDocument()
  expect(screen.queryByRole('note')).toBeNull()
  expect(mocked).toHaveBeenCalledWith('/api/chem/species/', { structure: '[NH3+]c1ccccc1.[Cl-]' })
})

test('charges that do not balance give a warning', async () => {
  mocked.mockResolvedValue({ smiles: 'x', display: '[C6H8N]+ [O4S]2−', formula: 'C6H8NO4S-', mw: 190, charge: -1, balanced: false,
    warning: 'The charges do not balance: + and 2− (net −). Add the counter-ion, or check the charges.', is_salt: true })
  show('[NH3+]c1ccccc1.[O-]S([O-])(=O)=O')
  expect(await screen.findByRole('note')).toHaveTextContent('The charges do not balance')
})
