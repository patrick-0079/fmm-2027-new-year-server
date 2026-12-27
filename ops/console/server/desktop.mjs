import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PublicError } from './history.mjs'

const run = promisify(execFile)
const powershell = join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)
const flags = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command']

export async function openPanel(url) {
  const options = { windowsHide: true, timeout: 15000 }
  if (process.platform === 'win32') {
    // Pass the single-use URL on stdin rather than including it in a command line.
    const opening = run(
      powershell,
      [
        ...flags,
        '$app = [Diagnostics.ProcessStartInfo]::new([Console]::ReadLine()); $app.UseShellExecute = $true; [void][Diagnostics.Process]::Start($app)',
      ],
      options
    )
    opening.child.stdin.on('error', () => {})
    opening.child.stdin.end(url + '\n')
    await opening
  } else {
    await run(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], options)
  }
}

// A browser file input can only supply a filename or the file's contents. Ask the
// local OS for a path, without loading the private key into the browser or Node.
const dialog = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Windows.Forms',
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  '$dialog = [Windows.Forms.OpenFileDialog]::new()',
  '$dialog.Title = "选择 SSH 私钥文件"',
  '$dialog.DereferenceLinks = $false',
  'if ($dialog.PSObject.Properties["AddToRecent"]) { $dialog.AddToRecent = $false }',
  '$owner = [Windows.Forms.Form]::new()',
  '$owner.TopMost = $true',
  '$owner.ShowInTaskbar = $false',
  'try { if ($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.FileName) } } finally { $dialog.Dispose(); $owner.Dispose() }',
].join('\n')

export async function pickKeyFile(signal) {
  const options = { signal, windowsHide: true, maxBuffer: 16384 }
  try {
    const { stdout } =
      process.platform === 'win32'
        ? await run(powershell, [...flags, dialog], options)
        : process.platform === 'darwin'
          ? await run(
              '/usr/bin/osascript',
              ['-e', 'POSIX path of (choose file with prompt "选择 SSH 私钥文件")'],
              options
            )
          : await run('zenity', ['--file-selection', '--title=选择 SSH 私钥文件'], options)
    return stdout.replace(/\r?\n$/, '')
  } catch (e) {
    if (
      signal.aborted ||
      (process.platform === 'linux' && e.code === 1 && !e.stderr) ||
      (process.platform === 'darwin' && e.stderr?.includes('(-128)'))
    )
      return ''
    throw new PublicError('系统文件选择器不可用，请粘贴密钥文件的绝对路径')
  }
}
