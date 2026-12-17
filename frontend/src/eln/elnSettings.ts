// Lab-book settings of the user, saved on the server: they follow the user to any computer (ported from abspace
// elnSettings.js, logic only).

export interface ElnSettings {
  /** How many experiments the dashboard shows */
  dashboard_size: number
  /** The sections of the experiment page the user closed */
  closed_sections: string[]
  [key: string]: unknown
}

export const ELN_SETTINGS_DEFAULTS: ElnSettings = { dashboard_size: 20, closed_sections: [] }

/** The settings of a user: the defaults, overridden by what the user saved (user.eln_settings) */
export function elnSettingsOf(user: { eln_settings?: Partial<ElnSettings> | null } | null | undefined): ElnSettings {
  return { ...ELN_SETTINGS_DEFAULTS, ...user?.eln_settings }
}
