/** CheMTlab look: clean, light, Apple-inspired (system font, soft shadows, pill buttons). */
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  createTheme,
  type MantineColorsTuple,
  Modal,
  Drawer,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  Table,
  Tabs,
  Textarea,
  TextInput,
  Tooltip,
  MultiSelect,
  TagsInput,
  FileInput,
} from '@mantine/core'

// Apple system blue #0071e3 at index 6
const apple: MantineColorsTuple = [
  '#e6f2ff',
  '#cce3fd',
  '#99c6fa',
  '#62a6f7',
  '#368cf4',
  '#1a7cf2',
  '#0071e3',
  '#0062c7',
  '#0057b2',
  '#004a9b',
]

const input = { radius: 'md' as const, size: 'sm' as const }

export const theme = createTheme({
  primaryColor: 'apple',
  colors: { apple },
  primaryShade: 6,
  white: '#ffffff',
  black: '#1d1d1f',
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif',
  headings: {
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI Variable Display", "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif',
    fontWeight: '600',
    sizes: {
      h1: { fontSize: '2.25rem', lineHeight: '1.15' },
      h2: { fontSize: '1.75rem', lineHeight: '1.2' },
      h3: { fontSize: '1.35rem', lineHeight: '1.3' },
      h4: { fontSize: '1.1rem', lineHeight: '1.35' },
    },
  },
  defaultRadius: 'md',
  radius: { xs: '6px', sm: '8px', md: '10px', lg: '14px', xl: '20px' },
  shadows: {
    xs: '0 1px 2px rgba(0,0,0,0.04)',
    sm: '0 1px 3px rgba(0,0,0,0.05), 0 1px 2px rgba(0,0,0,0.03)',
    md: '0 4px 14px rgba(0,0,0,0.06), 0 1px 3px rgba(0,0,0,0.04)',
    lg: '0 12px 32px rgba(0,0,0,0.08), 0 2px 6px rgba(0,0,0,0.04)',
    xl: '0 24px 60px rgba(0,0,0,0.12)',
  },
  cursorType: 'pointer',
  focusRing: 'auto',
  components: {
    Button: Button.extend({ defaultProps: { radius: 'xl', fw: 500 } }),
    ActionIcon: ActionIcon.extend({ defaultProps: { radius: 'xl' } }),
    Card: Card.extend({
      defaultProps: { radius: 'lg', shadow: 'sm', padding: 'lg', withBorder: false },
      styles: { root: { border: '1px solid rgba(0,0,0,0.06)' } },
    }),
    Paper: Paper.extend({ defaultProps: { radius: 'lg' } }),
    Badge: Badge.extend({ defaultProps: { radius: 'xl', variant: 'light' }, styles: { root: { textTransform: 'none', fontWeight: 600 } } }),
    TextInput: TextInput.extend({ defaultProps: input }),
    NumberInput: NumberInput.extend({ defaultProps: input }),
    Select: Select.extend({ defaultProps: { ...input, comboboxProps: { shadow: 'lg', radius: 'md' } } }),
    MultiSelect: MultiSelect.extend({ defaultProps: input }),
    TagsInput: TagsInput.extend({ defaultProps: input }),
    FileInput: FileInput.extend({ defaultProps: input }),
    Textarea: Textarea.extend({ defaultProps: input }),
    SegmentedControl: SegmentedControl.extend({ defaultProps: { radius: 'xl' } }),
    Modal: Modal.extend({ defaultProps: { radius: 'lg', shadow: 'xl', overlayProps: { backgroundOpacity: 0.25, blur: 6 } } }),
    Drawer: Drawer.extend({ defaultProps: { overlayProps: { backgroundOpacity: 0.2, blur: 4 } } }),
    Tooltip: Tooltip.extend({ defaultProps: { radius: 'md', withArrow: true } }),
    Tabs: Tabs.extend({ defaultProps: { radius: 'md' } }),
    Table: Table.extend({ defaultProps: { verticalSpacing: 'sm', horizontalSpacing: 'md', highlightOnHoverColor: '#f5f5f7' } }),
  },
})
