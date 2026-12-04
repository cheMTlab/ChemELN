import {
  Alert,
  Box,
  Button,
  Center,
  Divider,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core'
import { IconFlask2 } from '@tabler/icons-react'
import { useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'

import { login, startSso } from '../api/auth'
import type { InstanceConfig } from '../api/client'

export default function Login({ config }: { config: InstanceConfig }) {
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await login(email, password)
      await queryClient.invalidateQueries({ queryKey: ['session'] })
    } catch {
      setError('Wrong email or password.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Center mih="100vh" p="md" style={{ background: 'radial-gradient(1200px 600px at 50% -10%, #e8f2ff 0%, #ffffff 60%)' }}>
      <Paper shadow="xl" p={40} w={400} radius="xl" style={{ border: '1px solid rgba(0,0,0,0.06)' }}>
        <Stack>
          <Stack align="center" gap={6} mb="sm">
            <Box w={56} h={56} style={{ borderRadius: 16, background: 'linear-gradient(135deg,#0071e3,#34c759)', display: 'grid', placeItems: 'center' }}>
              <IconFlask2 size={30} color="white" stroke={1.8} />
            </Box>
            <Title order={2} ta="center">{config.instance_name}</Title>
            <Text c="dimmed" size="sm" ta="center">
              Lab notebook, chemical inventory &amp; screening
            </Text>
          </Stack>

          {config.sso_providers.map((p) => (
            <Button key={p.id} variant="filled" onClick={() => startSso(p.id)}>
              Sign in with {p.name}
            </Button>
          ))}
          {config.sso_providers.length > 0 && <Divider label="or" labelPosition="center" />}

          <form onSubmit={onSubmit}>
            <Stack>
              {error && <Alert color="red">{error}</Alert>}
              <TextInput
                size="md"
                label="Email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.currentTarget.value)}
              />
              <PasswordInput
                size="md"
                radius="md"
                label="Password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.currentTarget.value)}
              />
              <Button type="submit" loading={busy} size="md">
                Sign in
              </Button>
            </Stack>
          </form>
          <Text size="xs" c="dimmed" ta="center">
            v{config.version} · Your data stays on this institution&apos;s server.
            {config.support_email && <> · Help: <a href={`mailto:${config.support_email}`}>{config.support_email}</a></>}
          </Text>
        </Stack>
      </Paper>
    </Center>
  )
}
