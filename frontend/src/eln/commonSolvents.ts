// The solvents the lab writes most often (ported from abspace commonSolvents.js): suggestions for the name field of
// the solvents table (any other name can still be typed). value = how it is written in the table, label = the full name.
export interface CommonSolvent {
  value: string
  label: string
}

export const COMMON_SOLVENTS: CommonSolvent[] = [
  { value: 'DCM', label: 'Dichloromethane' },
  { value: 'Chloroform', label: 'Trichloromethane' },
  { value: 'DCE', label: '1,2-Dichloroethane' },
  { value: 'THF', label: 'Tetrahydrofuran' },
  { value: '2-MeTHF', label: '2-Methyltetrahydrofuran' },
  { value: 'Et2O', label: 'Diethyl ether' },
  { value: 'MTBE', label: 'Methyl tert-butyl ether' },
  { value: '1,4-Dioxane', label: '1,4-Dioxane' },
  { value: 'Toluene', label: 'Toluene' },
  { value: 'Benzene', label: 'Benzene' },
  { value: 'Chlorobenzene', label: 'Chlorobenzene' },
  { value: 'Hexane', label: 'Hexane' },
  { value: 'Heptane', label: 'Heptane' },
  { value: 'Pentane', label: 'Pentane' },
  { value: 'Cyclohexane', label: 'Cyclohexane' },
  { value: 'EtOAc', label: 'Ethyl acetate' },
  { value: 'Acetone', label: 'Acetone' },
  { value: 'MeCN', label: 'Acetonitrile' },
  { value: 'DMF', label: 'N,N-Dimethylformamide' },
  { value: 'DMAc', label: 'N,N-Dimethylacetamide' },
  { value: 'DMSO', label: 'Dimethyl sulfoxide' },
  { value: 'NMP', label: 'N-Methyl-2-pyrrolidone' },
  { value: 'MeOH', label: 'Methanol' },
  { value: 'EtOH', label: 'Ethanol' },
  { value: 'iPrOH', label: 'Isopropanol' },
  { value: 'n-BuOH', label: 'n-Butanol' },
  { value: 't-BuOH', label: 'tert-Butanol' },
  { value: 'Water', label: 'Water' },
  { value: 'Acetic acid', label: 'Acetic acid' },
  { value: 'Pyridine', label: 'Pyridine' },
  { value: 'TFE', label: '2,2,2-Trifluoroethanol' },
  { value: 'HFIP', label: '1,1,1,3,3,3-Hexafluoro-2-propanol' },
  { value: 'Nitromethane', label: 'Nitromethane' },
]
