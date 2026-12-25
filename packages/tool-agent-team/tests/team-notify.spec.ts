import { describe, expect, it } from 'vitest'
import { teamTools } from './render-text.ts'
import { TEST_PROJECT, TEST_REVIEWER, callTool, createTestToolHost } from './tool-test-host.ts'

const call = callTool

describe('team_message explicit notify', () => {
  it('forwards notify targets separately from display-only body @ text', async () => {
    const host = createTestToolHost()
    await call(teamTools().get('team_message')!, { action: 'start', projectRef: TEST_PROJECT, body: '@someone a plan', notify: [TEST_REVIEWER] }, host)
    expect(host.startThreadForAgent.mock.calls[0]![1]).toMatchObject({ body: '@someone a plan', notify: [TEST_REVIEWER] })
  })

  it('always sends the notify field, even when empty, so the Host does not fall back to body @ delivery', async () => {
    const host = createTestToolHost()
    await call(teamTools().get('team_message')!, { action: 'start', projectRef: TEST_PROJECT, body: '@someone please look' }, host)
    expect(host.startThreadForAgent.mock.calls[0]![1]).toMatchObject({ body: '@someone please look', notify: [] })
  })
})
