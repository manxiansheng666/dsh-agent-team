import { stat } from 'node:fs/promises'
import type { EnvironmentStore, Workspace } from '@deepseek-ai/dsh-workspace'

type LegacyWorkspace = Workspace & { readonly path?: unknown; status?: () => Promise<'ok' | 'missing-dir'> }

/** Main directory of a Workspace's default environment, or undefined when the environment is unavailable. */
export function workspaceMainDirectory(environments: EnvironmentStore | undefined, workspace: Workspace | undefined): string | undefined {
  if (workspace === undefined) return undefined
  if (environments !== undefined) {
    try {
      const directory = environments.mainDirectory(workspace.defaultEnvironmentId)
      if (directory !== undefined) return directory
    } catch {
      // Fall through to the pre-0.4 fixture shape below.
    }
  }
  const legacy = (workspace as LegacyWorkspace).path
  return typeof legacy === 'string' ? legacy : undefined
}

/** Whether a Workspace's main directory currently exists and is a directory. */
export async function workspaceDirectoryStatus(environments: EnvironmentStore | undefined, workspace: Workspace | undefined): Promise<'ok' | 'missing-dir'> {
  if (workspace === undefined) return 'missing-dir'
  if (environments !== undefined) {
    try {
      const directory = environments.mainDirectory(workspace.defaultEnvironmentId)
      if (directory !== undefined) return (await stat(directory)).isDirectory() ? 'ok' : 'missing-dir'
    } catch {
      // Pre-0.4 fixtures expose status() or a path without environments.
    }
  }
  const legacyStatus = (workspace as LegacyWorkspace).status
  if (typeof legacyStatus === 'function') return legacyStatus.call(workspace)
  const legacy = workspaceMainDirectory(undefined, workspace)
  if (legacy === undefined) return 'missing-dir'
  try {
    return (await stat(legacy)).isDirectory() ? 'ok' : 'missing-dir'
  } catch {
    return 'missing-dir'
  }
}
