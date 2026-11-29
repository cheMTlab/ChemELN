import { Alert, Box, Button, Group, Select, Text } from '@mantine/core'
import { IconCamera, IconCameraOff } from '@tabler/icons-react'
import type { IScannerControls } from '@zxing/browser'
import { useEffect, useRef, useState } from 'react'

/** Camera barcode/QR scanner (ZXing). Calls onScan once per distinct code (2 s debounce). */
export default function BarcodeScanner({ onScan }: { onScan: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const controls = useRef<IScannerControls | null>(null)
  const last = useRef<{ code: string; at: number }>({ code: '', at: 0 })
  const [on, setOn] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [devices, setDevices] = useState<{ value: string; label: string }[]>([])
  const [device, setDevice] = useState<string | null>(null)

  useEffect(() => {
    if (!on || !video.current) return
    let cancelled = false
    ;(async () => {
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser')
        const reader = new BrowserMultiFormatReader()
        const list = await BrowserMultiFormatReader.listVideoInputDevices()
        if (!cancelled) setDevices(list.map((d, i) => ({ value: d.deviceId, label: d.label || `Camera ${i + 1}` })))
        const back = list.find((d) => /back|rear|environment/i.test(d.label))
        const id = device ?? back?.deviceId ?? list[0]?.deviceId
        controls.current = await reader.decodeFromVideoDevice(id, video.current!, (result) => {
          if (!result) return
          const code = result.getText().trim()
          const now = Date.now()
          if (code === last.current.code && now - last.current.at < 2000) return
          last.current = { code, at: now }
          navigator.vibrate?.(60)
          onScan(code)
        })
        if (cancelled) controls.current.stop()
      } catch (e) {
        setError((e as Error).message || 'Camera not available')
        setOn(false)
      }
    })()
    return () => {
      cancelled = true
      controls.current?.stop()
      controls.current = null
    }
  }, [on, device, onScan])

  return (
    <Box>
      <Group mb="xs">
        <Button
          variant={on ? 'default' : 'filled'}
          leftSection={on ? <IconCameraOff size={16} /> : <IconCamera size={16} />}
          onClick={() => {
            setError(null)
            setOn(!on)
          }}
        >
          {on ? 'Stop camera' : 'Use camera'}
        </Button>
        {on && devices.length > 1 && <Select size="sm" data={devices} value={device} onChange={setDevice} placeholder="Camera" w={220} />}
      </Group>
      {error && (
        <Alert color="orange" mb="xs">
          {error}. Camera access needs HTTPS (or localhost) and permission in the browser.
        </Alert>
      )}
      <Box
        style={{
          display: on ? 'block' : 'none',
          borderRadius: 16,
          overflow: 'hidden',
          background: '#000',
          position: 'relative',
          maxWidth: 520,
          aspectRatio: '4 / 3',
        }}
      >
        <video ref={video} style={{ width: '100%', height: '100%', objectFit: 'cover' }} muted playsInline />
        <Box style={{ position: 'absolute', inset: '25% 12%', border: '2px solid rgba(255,255,255,0.85)', borderRadius: 12, boxShadow: '0 0 0 9999px rgba(0,0,0,0.25)' }} />
      </Box>
      {!on && (
        <Text size="xs" c="dimmed">
          Works with phone and laptop cameras (QR, Code 128, DataMatrix, EAN). USB scanners type into the field below.
        </Text>
      )}
    </Box>
  )
}
