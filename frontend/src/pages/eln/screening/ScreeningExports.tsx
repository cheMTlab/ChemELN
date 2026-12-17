// "Export with the reaction: Excel Word PDF": the screening files made by the server (plain links with download)
import { SCREENING_FORMATS, screeningExportUrl } from './api'

export default function ScreeningExports({ experimentId }: { experimentId: string | number }) {
  return (
    <>
      <span className="muted">Export with the reaction:</span>
      {SCREENING_FORMATS.map(([format, label]) => (
        <a key={format} className="btn-secondary btn-small" href={screeningExportUrl(experimentId, format)} download>
          {label}
        </a>
      ))}
    </>
  )
}
