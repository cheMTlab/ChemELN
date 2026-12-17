// "Lot / Inventory" cell of the reactant and product rows (port of abspace InventoryCell.jsx): the compound linked
// (code, where its bottle is, who holds it), or the experiment the product comes from; "Change" / "Link to inventory".
import { Link } from 'react-router-dom'

import type { Row, Solvent } from './types'

export default function InventoryCell({ component, locked, onEdit }: {
  component: Row | Solvent
  locked: boolean
  onEdit: () => void
}) {
  const container = component.container
  const bottles = component.compound_bottles
  const location = container ? container.location_code : bottles?.location_code ?? null
  const holder = container ? container.held_by : bottles?.held_by ?? null
  const source = 'source' in component ? (component as Row).source : null
  const name = component.name ?? ''
  let content = null
  if (component.compound_id) {
    content = (
      <>
        <Link to={`/inventory?compound=${component.compound_id}`} className="mono" title={component.compound?.name ?? undefined}>
          {component.compound?.internal_code || 'See inventory'}
        </Link>
        {container?.barcode && (
          <Link to={`/containers/${container.id}`} className="mono muted" title="The bottle"> {container.barcode}</Link>
        )}
        {location && (
          <span className="mono muted" title={container ? 'Location of the bottle' : 'All the available bottles are here'}> · {location}</span>
        )}
        {holder && <span className="inventory-cell-holder muted">Assigned to {holder}</span>}
      </>
    )
  } else if (source && source.experiment_id != null) {
    content = (
      <Link to={`/eln/${source.experiment_id}`} className="mono" title={`Product ${source.name} of ${source.experiment_code}`}>
        {source.experiment_code}
      </Link>
    )
  } else if (source) {
    content = <span className="muted">from an experiment you cannot see</span>
  } else if (locked) {
    content = <span className="muted">—</span>
  }
  const linked = Boolean(component.compound_id || source)
  return (
    <span className="inventory-cell">
      {content}
      {!locked && (
        <button type="button" className="link-button inventory-cell-change" onClick={onEdit}
          aria-label={linked ? `Change link: ${name}` : `Link to inventory: ${name}`}>
          {linked ? 'Change' : 'Link to inventory'}
        </button>
      )}
    </span>
  )
}
