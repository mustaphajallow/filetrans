import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import JSZip from 'jszip'
import './App.css'

type Device = {
  id: string
  name: string
  role: 'client' | 'server'
  status: 'online' | 'offline'
  lastSeen: string
}

type Transfer = {
  id: string
  targetDeviceId: string
  requesterDeviceId: string
  requesterName: string
  fileName: string
  fileSizeBytes: number
  note: string
  status: 'pending' | 'accepted' | 'rejected'
  message: string
  hasFile: boolean
  createdAt: string
  updatedAt: string
}

type ServerDetails = {
  workspaceId: string
  name: string
  ip: string
  port: number
  storage: string
  accessKeyRequired: boolean
}

type WorkspaceSettings = {
  deviceId: string
  deviceName: string
  serverUrl: string
  workspaceId: string
  accessKey: string
  hostThisDevice: boolean
}

type View = 'overview' | 'transfers' | 'files' | 'devices' | 'settings' | 'share'
type IconName =
  | 'dashboard'
  | 'transfer'
  | 'folder'
  | 'devices'
  | 'settings'
  | 'plus'
  | 'refresh'
  | 'upload'
  | 'download'
  | 'check'
  | 'close'
  | 'server'
  | 'more'
  | 'clock'
  | 'lock'
  | 'arrow'
  | 'paperclip'

const SETTINGS_KEY = 'filetrans.workspace-settings'
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')

type JoinInvite = {
  serverUrl: string
  workspaceId: string
}

function normalizeServerUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString().replace(/\/$/, '') : ''
  } catch {
    return ''
  }
}

function readJoinInvite(): JoinInvite | null {
  const params = new URLSearchParams(window.location.search)
  const serverUrl = normalizeServerUrl(params.get('server') || '')
  const workspaceId = params.get('workspace') || ''
  return serverUrl && workspaceId ? { serverUrl, workspaceId } : null
}

const JOIN_INVITE = readJoinInvite()

function createDeviceId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `filetrans-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function readSettings(): WorkspaceSettings {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY)
    if (stored) {
      const settings = JSON.parse(stored) as Partial<WorkspaceSettings>
      return {
        deviceId: settings.deviceId || createDeviceId(),
        deviceName: settings.deviceName || 'My device',
        serverUrl: JOIN_INVITE?.serverUrl || settings.serverUrl || API_BASE,
        workspaceId: JOIN_INVITE?.workspaceId || settings.workspaceId || '',
        accessKey: settings.accessKey || '',
        hostThisDevice: JOIN_INVITE ? false : settings.hostThisDevice || false,
      }
    }
  } catch {
    // The app can still run when browser storage is unavailable.
  }

  return {
    deviceId: createDeviceId(),
    deviceName: 'My device',
    serverUrl: JOIN_INVITE?.serverUrl || API_BASE,
    workspaceId: JOIN_INVITE?.workspaceId || '',
    accessKey: '',
    hostThisDevice: false,
  }
}

function buildWorkspaceInvite(settings: Pick<WorkspaceSettings, 'serverUrl' | 'workspaceId' | 'accessKey'>) {
  const serverBase = settings.serverUrl.trim().replace(/\/$/, '')
  if (!serverBase || !settings.workspaceId) return ''

  try {
    const baseUrl = new URL(serverBase)
    const params = new URLSearchParams({
      server: serverBase,
      workspace: settings.workspaceId,
    })
    if (settings.accessKey) params.set('key', settings.accessKey)
    return `${baseUrl.origin}${baseUrl.pathname === '/' ? '' : baseUrl.pathname}?${params.toString()}`
  } catch {
    return `${serverBase}?workspace=${encodeURIComponent(settings.workspaceId)}&server=${encodeURIComponent(serverBase)}`
  }
}

function formatBytes(bytes: number) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** unit).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf())
    ? 'Just now'
    : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)
}

async function createArchiveFromFiles(files: File[], onProgress?: (percent: number) => void) {
  if (files.length === 1 && !files[0].webkitRelativePath && !files[0].name.toLowerCase().endsWith('.zip')) {
    return files[0]
  }

  const zip = new JSZip()
  for (const file of files) {
    const relativePath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
    zip.file(relativePath.replace(/^[/\\]+/, ''), file)
  }

  const blob = await zip.generateAsync(
    { type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } },
    (metadata) => {
      if (onProgress) onProgress(Math.min(100, Math.round(metadata.percent)))
    },
  )

  const baseName = files[0]?.name.replace(/\.[^/.]+$/, '') || 'shared-files'
  return new File([blob], `${baseName}.zip`, { type: 'application/zip' })
}

function timeAgo(value: string) {
  const difference = Date.now() - new Date(value).valueOf()
  if (difference < 60_000) return 'just now'
  if (difference < 3_600_000) return `${Math.floor(difference / 60_000)} min ago`
  if (difference < 86_400_000) return `${Math.floor(difference / 3_600_000)} hr ago`
  return `${Math.floor(difference / 86_400_000)} days ago`
}

function Icon({ name, size = 19 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, ReactNode> = {
    dashboard: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    transfer: <><path d="M7 7h11l-3-3" /><path d="m18 7-3 3" /><path d="M17 17H6l3 3" /><path d="m6 17 3-3" /></>,
    folder: <><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" /><path d="M3 10h18" /></>,
    devices: <><rect x="4" y="3" width="16" height="12" rx="2" /><path d="M8 21h8" /><path d="M12 15v6" /><circle cx="17" cy="18" r="3" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.12 2.12-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.04 1.56V20.3h-3v-.08a1.7 1.7 0 0 0-1.04-1.56 1.7 1.7 0 0 0-1.88.34l-.06.06-2.12-2.12.06-.06A1.7 1.7 0 0 0 7 15a1.7 1.7 0 0 0-1.56-1.04h-.08v-3h.08A1.7 1.7 0 0 0 7 9.92a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.12-2.12.06.06a1.7 1.7 0 0 0 1.88.34 1.7 1.7 0 0 0 1.04-1.56V4.62h3v.08a1.7 1.7 0 0 0 1.04 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06 2.12 2.12-.06.06a1.7 1.7 0 0 0-.34 1.88 1.7 1.7 0 0 0 1.56 1.04h.08v3h-.08A1.7 1.7 0 0 0 19.4 15z" /></>,
    plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
    refresh: <><path d="M20 11a8 8 0 1 0 2 5.3" /><path d="M20 4v7h-7" /></>,
    upload: <><path d="M12 16V3" /><path d="m7 8 5-5 5 5" /><path d="M5 21h14" /></>,
    download: <><path d="M12 3v13" /><path d="m7 11 5 5 5-5" /><path d="M5 21h14" /></>,
    check: <path d="m5 12 4.2 4.2L19 6.5" />,
    close: <><path d="m6 6 12 12" /><path d="m18 6-12 12" /></>,
    server: <><rect x="3" y="3" width="18" height="7" rx="2" /><rect x="3" y="14" width="18" height="7" rx="2" /><path d="M7 6.5h.01M7 17.5h.01M11 6.5h6M11 17.5h6" /></>,
    more: <><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="19" cy="12" r="1" fill="currentColor" /></>,
    clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></>,
    lock: <><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
    paperclip: <path d="m20.4 11.6-7.8 7.8a5 5 0 0 1-7-7l8.2-8.2a3.5 3.5 0 0 1 5 5L10.6 17a2 2 0 0 1-2.8-2.8l7-7" />,
  }

  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

function App() {
  const [settings, setSettings] = useState<WorkspaceSettings>(readSettings)
  const [draftSettings, setDraftSettings] = useState<WorkspaceSettings>(settings)
  const [devices, setDevices] = useState<Device[]>([])
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [server, setServer] = useState<ServerDetails | null>(null)
  const [view, setView] = useState<View>('overview')
  const [selectedDeviceId, setSelectedDeviceId] = useState('')
  const [selectedServerDeviceId, setSelectedServerDeviceId] = useState<string | null>(null)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [uploadMode, setUploadMode] = useState<'files' | 'folder'>('files')
  const [note, setNote] = useState('')
  const [composerOpen, setComposerOpen] = useState(false)
  const [isSending, setIsSending] = useState(false)
  const [isCompressing, setIsCompressing] = useState(false)
  const [compressionProgress, setCompressionProgress] = useState(0)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({})
  const [isSavingServer, setIsSavingServer] = useState(false)
  const [message, setMessage] = useState('')
  const [connectionError, setConnectionError] = useState('')
  const [inviteCopied, setInviteCopied] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadRequestRef = useRef<XMLHttpRequest | null>(null)
  const uploadCancelledRef = useRef(false)

  const apiBase = settings.serverUrl.replace(/\/$/, '')
  const shareableInvite = useMemo(
    () => buildWorkspaceInvite(settings),
    [settings],
  )

  const apiRequest = useCallback(async <T,>(path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (settings.accessKey) headers.set('X-FileTrans-Key', settings.accessKey)
    const response = await fetch(`${apiBase}${path}`, { ...init, headers })
    const contentType = response.headers.get('content-type') || ''
    const payload: unknown = contentType.includes('application/json') ? await response.json() : null
    if (!response.ok) {
      const detail = payload && typeof payload === 'object' && 'detail' in payload ? String(payload.detail) : 'Unable to contact the shared workspace.'
      throw new Error(detail)
    }
    return payload as T
  }, [apiBase, settings.accessKey])

  const refreshWorkspace = useCallback(async () => {
    if (!settings.deviceName.trim()) return
    try {
      await apiRequest<{ ok: boolean }>('/api/devices/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: settings.deviceId,
          name: settings.deviceName.trim(),
          role: settings.hostThisDevice ? 'server' : 'client',
        }),
      })
      const [deviceData, transferData, serverData] = await Promise.all([
        apiRequest<{ devices: Device[] }>('/api/devices'),
        apiRequest<Transfer[]>(`/api/transfers?deviceId=${encodeURIComponent(settings.deviceId)}`),
        apiRequest<ServerDetails>('/api/server'),
      ])
      setDevices(deviceData.devices)
      setTransfers(transferData)
      setServer(serverData)
      setConnectionError('')
    } catch (error) {
      setServer(null)
      setConnectionError(error instanceof Error ? error.message : 'The shared workspace is unavailable.')
    }
  }, [apiRequest, settings.deviceId, settings.deviceName, settings.hostThisDevice])

  useEffect(() => {
    void refreshWorkspace()
    const timer = window.setInterval(() => void refreshWorkspace(), 20_000)
    return () => window.clearInterval(timer)
  }, [refreshWorkspace])

  useEffect(() => {
    const available = devices.filter((device) => device.id !== settings.deviceId && device.status === 'online')
    if (!available.some((device) => device.id === selectedDeviceId)) {
      setSelectedDeviceId(available[0]?.id || '')
    }
  }, [devices, selectedDeviceId, settings.deviceId])

  const peers = useMemo(
    () => devices.filter((device) => device.id !== settings.deviceId && device.status === 'online'),
    [devices, settings.deviceId],
  )
  const selectedDevice = peers.find((device) => device.id === selectedDeviceId) || null
  const receivedTransfers = transfers.filter((transfer) => transfer.targetDeviceId === settings.deviceId)
  const pendingIncoming = receivedTransfers.filter((transfer) => transfer.status === 'pending')
  const sharedFiles = transfers.filter((transfer) => transfer.status === 'accepted' && transfer.hasFile)
  const sentSharedFiles = sharedFiles.filter((transfer) => transfer.requesterDeviceId === settings.deviceId)
  const receivedSharedFiles = sharedFiles.filter((transfer) => transfer.targetDeviceId === settings.deviceId)
  const selectedServerDevice = devices.find((device) => device.id === selectedServerDeviceId) || null

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target
    const files = Array.from(input.files || [])
    if (!files.length) {
      setSelectedFile(null)
      setIsCompressing(false)
      setCompressionProgress(0)
      return
    }

    const sourceFiles = files.filter((file) => file && file.name)
    if (!sourceFiles.length) {
      setSelectedFile(null)
      setIsCompressing(false)
      setCompressionProgress(0)
      return
    }

    const isFolderSelection = uploadMode === 'folder' || Boolean(
      input.webkitdirectory ||
      (input as HTMLInputElement & { directory?: boolean }).directory ||
      sourceFiles.some((file) => (file as File & { webkitRelativePath?: string }).webkitRelativePath?.includes('/')) ||
      sourceFiles.length > 1,
    )

    try {
      if (isFolderSelection) {
        setIsCompressing(true)
        setCompressionProgress(0)
        setMessage('Compressing folder…')
        const archive = await createArchiveFromFiles(sourceFiles, (percent) => {
          setCompressionProgress(percent)
        })
        setSelectedFile(archive)
        setMessage('Folder compressed and ready to share.')
      } else {
        setSelectedFile(sourceFiles[0])
      }
    } catch (error) {
      setSelectedFile(null)
      setMessage(error instanceof Error ? error.message : 'The folder could not be compressed.')
    } finally {
      setIsCompressing(false)
      setCompressionProgress(0)
      input.value = ''
    }
  }

  const openFilePicker = (mode: 'files' | 'folder') => {
    setUploadMode(mode)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
      if (mode === 'folder') {
        fileInputRef.current.setAttribute('webkitdirectory', '')
        fileInputRef.current.setAttribute('directory', '')
      } else {
        fileInputRef.current.removeAttribute('webkitdirectory')
        fileInputRef.current.removeAttribute('directory')
      }
      fileInputRef.current.click()
    }
  }

  const openComposer = () => {
    setMessage('')
    setUploadMode('files')
    setComposerOpen(true)
    setView('share')
  }

  const cancelUpload = useCallback(() => {
    uploadCancelledRef.current = true
    uploadRequestRef.current?.abort()
    setIsSending(false)
    setUploadProgress(0)
    setMessage('Upload cancelled.')
  }, [])

  const handleSend = async () => {
    if (!selectedFile || !selectedDevice) {
      setMessage('Choose an online device and a file to start a secure share.')
      return
    }

    uploadCancelledRef.current = false
    setIsSending(true)
    setUploadProgress(0)
    setMessage('')
    try {
      const transfer = await apiRequest<Transfer>('/api/transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeviceId: selectedDevice.id,
          requesterDeviceId: settings.deviceId,
          requesterName: settings.deviceName.trim(),
          fileName: selectedFile.name,
          fileSizeBytes: selectedFile.size,
          note,
        }),
      })

      let uploadedBytes = 0
      const chunkSize = 8 * 1024 * 1024
      while (uploadedBytes < selectedFile.size && !uploadCancelledRef.current) {
        const remainingBytes = selectedFile.size - uploadedBytes
        const chunk = selectedFile.slice(uploadedBytes, uploadedBytes + Math.min(chunkSize, remainingBytes))
        const body = new FormData()
        body.append('file', chunk, selectedFile.name)

        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          uploadRequestRef.current = xhr
          xhr.open('POST', `${apiBase}/api/transfers/${transfer.id}/file`)
          if (settings.accessKey) xhr.setRequestHeader('X-FileTrans-Key', settings.accessKey)
          xhr.setRequestHeader('X-File-Offset', String(uploadedBytes))

          xhr.upload.onprogress = (event) => {
            if (!event.lengthComputable) return
            const nextProgress = Math.min(100, Math.round(((uploadedBytes + event.loaded) / selectedFile.size) * 100))
            setUploadProgress(nextProgress)
          }

          xhr.onload = () => {
            if (uploadCancelledRef.current) {
              reject(new DOMException('Upload cancelled', 'AbortError'))
              return
            }
            if (xhr.status >= 200 && xhr.status < 300) {
              try {
                const payload = JSON.parse(xhr.responseText || '{}') as { uploadedBytes?: number; complete?: boolean }
                uploadedBytes = Number(payload.uploadedBytes ?? uploadedBytes + chunk.size)
                if (payload.complete || uploadedBytes >= selectedFile.size) {
                  setUploadProgress(100)
                }
                resolve()
                return
              } catch {
                reject(new Error('The file could not be uploaded.'))
                return
              }
            }

            let detail = 'The file could not be uploaded.'
            try {
              const payload = JSON.parse(xhr.responseText) as { detail?: string }
              if (payload?.detail) detail = payload.detail
            } catch {
              // Ignore non-JSON server responses.
            }
            reject(new Error(detail))
          }

          xhr.onerror = () => {
            if (uploadCancelledRef.current) {
              reject(new DOMException('Upload cancelled', 'AbortError'))
              return
            }
            reject(new Error('Connection dropped. Retrying upload…'))
          }

          xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
          xhr.send(body)
        }).catch(async (error) => {
          if (uploadCancelledRef.current || (error instanceof DOMException && error.name === 'AbortError')) {
            throw error
          }
          await new Promise((retryResolve) => window.setTimeout(retryResolve, 1500))
        })
      }

      if (uploadCancelledRef.current) {
        throw new DOMException('Upload cancelled', 'AbortError')
      }

      setMessage(`${selectedFile.name} is ready for ${selectedDevice.name} to accept.`)
      setSelectedFile(null)
      setNote('')
      if (fileInputRef.current) fileInputRef.current.value = ''
      setComposerOpen(false)
      await refreshWorkspace()
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setMessage('Upload cancelled.')
      } else {
        setMessage(error instanceof Error ? error.message : 'The file could not be shared.')
      }
    } finally {
      uploadRequestRef.current = null
      setIsSending(false)
      setUploadProgress(0)
    }
  }

  const handleDecision = async (transfer: Transfer, decision: 'accept' | 'reject') => {
    try {
      await apiRequest<Transfer>(`/api/transfers/${transfer.id}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          message: decision === 'accept' ? 'Shared file accepted.' : 'Shared file declined.',
        }),
      })
      await refreshWorkspace()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'This request could not be updated.')
    }
  }

  const handleDownload = async (transfer: Transfer) => {
    setDownloadProgress((previous) => ({ ...previous, [transfer.id]: 0 }))

    try {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', `${apiBase}/api/transfers/${transfer.id}/download`)
      if (settings.accessKey) xhr.setRequestHeader('X-FileTrans-Key', settings.accessKey)
      xhr.responseType = 'blob'

      xhr.onprogress = (event) => {
        if (!event.lengthComputable) return
        const nextProgress = Math.min(100, Math.round((event.loaded / event.total) * 100))
        setDownloadProgress((previous) => ({ ...previous, [transfer.id]: nextProgress }))
      }

      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) {
          const payload = xhr.response instanceof Blob ? null : null
          const message = payload && typeof payload === 'object' ? (payload as { detail?: string }).detail : 'The file could not be downloaded.'
          setMessage(message || 'The file could not be downloaded.')
          setDownloadProgress((previous) => {
            const next = { ...previous }
            delete next[transfer.id]
            return next
          })
          return
        }

        const link = document.createElement('a')
        const blob = xhr.response as Blob
        const objectUrl = URL.createObjectURL(blob)
        link.href = objectUrl
        link.download = transfer.fileName
        document.body.append(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(objectUrl)

        setDownloadProgress((previous) => ({ ...previous, [transfer.id]: 100 }))
        window.setTimeout(() => {
          setDownloadProgress((current) => {
            const next = { ...current }
            delete next[transfer.id]
            return next
          })
        }, 800)
      }

      xhr.onerror = () => {
        setMessage('The file could not be downloaded.')
        setDownloadProgress((previous) => {
          const next = { ...previous }
          delete next[transfer.id]
          return next
        })
      }

      xhr.send()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The file could not be downloaded.')
      setDownloadProgress((previous) => {
        const next = { ...previous }
        delete next[transfer.id]
        return next
      })
    }
  }

  const saveSettings = async () => {
    const next = {
      ...draftSettings,
      deviceName: draftSettings.deviceName.trim() || 'My device',
      serverUrl: draftSettings.serverUrl.trim().replace(/\/$/, ''),
    }
    setIsSavingServer(true)
    try {
      const headers = new Headers()
      if (next.accessKey) headers.set('X-FileTrans-Key', next.accessKey)
      const response = await fetch(`${next.serverUrl}/api/health`, { headers })
      if (!response.ok) throw new Error('No FileTrans server was found at that address.')

      const serverResponse = await fetch(`${next.serverUrl}/api/server`, { headers })
      const serverPayload = serverResponse.ok ? await serverResponse.json().catch(() => null) : null
      const merged = {
        ...next,
        workspaceId: serverPayload?.workspaceId || next.workspaceId || '',
      }

      localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged))
      setSettings(merged)
      setDraftSettings(merged)
      setMessage('Workspace connection saved. This device is now visible to the team.')
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : 'Could not reach that server.')
    } finally {
      setIsSavingServer(false)
    }
  }

  const copyShareLink = async () => {
    if (!shareableInvite) {
      setMessage('Save a valid server connection first so the share link can be generated.')
      return
    }

    try {
      await navigator.clipboard.writeText(shareableInvite)
      setInviteCopied(true)
      setMessage('Device connection link copied. Send it to another device to join this transfer workspace.')
      window.setTimeout(() => setInviteCopied(false), 1800)
    } catch {
      const fallback = document.createElement('textarea')
      fallback.value = shareableInvite
      document.body.appendChild(fallback)
      fallback.select()
      document.execCommand('copy')
      fallback.remove()
      setInviteCopied(true)
      setMessage('Device connection link copied. Send it to another device to join this transfer workspace.')
      window.setTimeout(() => setInviteCopied(false), 1800)
    }
  }

  const navItems: Array<{ id: View; label: string; icon: IconName }> = [
    { id: 'overview', label: 'Overview', icon: 'dashboard' },
    { id: 'transfers', label: 'Transfers', icon: 'transfer' },
    { id: 'share', label: 'Share', icon: 'upload' },
    { id: 'files', label: 'Shared files', icon: 'folder' },
    { id: 'devices', label: 'Devices', icon: 'devices' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ]

  const renderTransferRows = (items: Transfer[], compact = false) => {
    if (!items.length) {
      return <div className="empty-state"><Icon name="folder" size={23} /><span>No shared files here yet.</span></div>
    }

    return <div className={`transfer-list ${compact ? 'compact-list' : ''}`}>
      {items.map((transfer) => {
        const incoming = transfer.targetDeviceId === settings.deviceId
        const downloadPercent = downloadProgress[transfer.id]
        const isDownloading = typeof downloadPercent === 'number'
        return (
          <article className="transfer-row" key={transfer.id}>
            <div className={`file-icon ${transfer.status}`}><Icon name={incoming ? 'download' : 'upload'} size={18} /></div>
            <div className="transfer-main">
              <div className="transfer-title-row">
                <strong>{transfer.fileName}</strong>
                <span className={`status-tag ${transfer.status}`}>{transfer.status === 'pending' ? 'Waiting' : transfer.status}</span>
              </div>
              <p>{incoming ? `From ${transfer.requesterName}` : 'Shared by you'} <span>•</span> {formatBytes(transfer.fileSizeBytes)} <span>•</span> {timeAgo(transfer.updatedAt)}</p>
              {!compact && transfer.note ? <small>{transfer.note}</small> : null}
            </div>
            <div className="transfer-actions download-actions">
              {incoming && transfer.status === 'pending' ? (
                <>
                  <button className="round-action accept" type="button" onClick={() => void handleDecision(transfer, 'accept')} aria-label={`Accept ${transfer.fileName}`}><Icon name="check" size={17} /></button>
                  <button className="round-action decline" type="button" onClick={() => void handleDecision(transfer, 'reject')} aria-label={`Decline ${transfer.fileName}`}><Icon name="close" size={17} /></button>
                </>
              ) : transfer.status === 'accepted' && transfer.hasFile ? (
                <div className="download-action-wrap">
                  <button className="round-action download" type="button" onClick={() => void handleDownload(transfer)} aria-label={`Download ${transfer.fileName}`}>
                    {isDownloading ? <span className="download-progress-text">{downloadPercent}%</span> : <Icon name="download" size={17} />}
                  </button>
                  {isDownloading ? <div className="download-progress-line"><span style={{ width: `${downloadPercent}%` }} /></div> : null}
                </div>
              ) : <button className="round-action muted" type="button" aria-label="More transfer details"><Icon name="more" size={17} /></button>}
            </div>
          </article>
        )
      })}
    </div>
  }

  const renderOverview = () => (
    <>
      <section className="stats-grid" aria-label="Workspace statistics">
        <div className="stat-card"><span className="stat-icon blue"><Icon name="folder" size={19} /></span><div><p>Shared files</p><strong>{sharedFiles.length}</strong><small>{sharedFiles.length ? `${sharedFiles.length} available to download` : 'Start your first share'}</small></div></div>
        <div className="stat-card"><span className="stat-icon coral"><Icon name="transfer" size={19} /></span><div><p>Awaiting you</p><strong>{pendingIncoming.length}</strong><small>{pendingIncoming.length ? 'Needs your decision' : 'All caught up'}</small></div></div>
        <div className="stat-card"><span className="stat-icon mint"><Icon name="devices" size={19} /></span><div><p>Team devices</p><strong>{devices.filter((device) => device.status === 'online').length}</strong><small>{server ? `Server: ${server.name}` : 'Connect a server'}</small></div></div>
      </section>

      <section className="performance-card">
        <div className="section-heading"><div><h3>Workspace activity</h3><p>Files sent and accepted this week</p></div><span className="date-chip">Last 7 days</span></div>
        <div className="chart" aria-label="File sharing activity chart">
          <div className="y-labels"><span>12</span><span>8</span><span>4</span><span>0</span></div>
          <div className="chart-lines"><div className="grid-line line-1" /><div className="grid-line line-2" /><div className="grid-line line-3" /><svg viewBox="0 0 640 180" preserveAspectRatio="none" role="img"><path className="chart-blue" d="M0 110 C35 74, 56 115, 91 95 S154 49, 190 84 S247 137, 282 76 S342 51, 373 81 S434 106, 471 58 S533 42, 562 88 S606 122, 640 66" /><path className="chart-gold" d="M0 137 C39 117, 59 97, 93 127 S151 137, 185 112 S246 64, 280 132 S341 138, 375 115 S436 120, 472 100 S528 138, 565 117 S609 106, 640 125" /></svg><div className="chart-dot" /></div>
          <div className="x-labels"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>
        </div>
      </section>

      <section className="queue-section">
        <div className="section-heading"><div><h3>Transfer queue</h3><p>{pendingIncoming.length ? `${pendingIncoming.length} incoming file${pendingIncoming.length === 1 ? '' : 's'} need attention` : 'Everything is moving smoothly'}</p></div><button className="text-button" type="button" onClick={() => setView('transfers')}>View all <Icon name="arrow" size={15} /></button></div>
        {renderTransferRows(transfers.slice(0, 4), true)}
      </section>
    </>
  )

  const renderDevices = () => (
    <section className="content-card device-page">
      <div className="section-heading"><div><h3>Team devices</h3><p>Every device connected to this shared workspace appears here.</p></div><button className="secondary-button" type="button" onClick={() => void refreshWorkspace()}><Icon name="refresh" size={16} /> Refresh</button></div>
      <div className="device-grid">
        {devices.map((device) => (
          <article
            className={`device-tile ${device.role === 'server' ? 'server-tile' : ''} ${selectedServerDeviceId === device.id ? 'selected' : ''}`}
            key={device.id}
            onClick={() => device.role === 'server' && setSelectedServerDeviceId((current) => current === device.id ? null : device.id)}
            role={device.role === 'server' ? 'button' : undefined}
            tabIndex={device.role === 'server' ? 0 : -1}
            onKeyDown={(event) => {
              if (device.role === 'server' && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault()
                setSelectedServerDeviceId((current) => current === device.id ? null : device.id)
              }
            }}
          >
            <div className="device-tile-top"><span className={`device-avatar ${device.id === settings.deviceId ? 'self' : ''}`}>{device.name.slice(0, 1).toUpperCase()}</span><span className={`live-dot ${device.status}`} /></div>
            <h4>{device.name}{device.id === settings.deviceId ? ' (you)' : ''}</h4>
            <p>{device.role === 'server' ? 'Server-enabled device' : 'Workspace member'}</p>
            <div className="device-tile-footer"><span className={`status-tag ${device.status === 'online' ? 'accepted' : 'rejected'}`}>{device.status}</span><small>{device.status === 'online' ? 'Active now' : `Seen ${timeAgo(device.lastSeen)}`}</small></div>
          </article>
        ))}
      </div>

      {selectedServerDevice && selectedServerDevice.role === 'server' ? (
        <div className="server-device-files">
          <div className="section-heading">
            <div>
              <h3>{selectedServerDevice.name} files</h3>
              <p>Files currently available on this server.</p>
            </div>
          </div>
          {sharedFiles.length ? renderTransferRows(sharedFiles) : <div className="empty-state"><Icon name="folder" size={23} /><span>No shared files are available on this server yet.</span></div>}
        </div>
      ) : null}
    </section>
  )

  const renderSettings = () => (
    <section className="settings-layout">
      <div className="content-card connection-card">
        <div className="section-heading"><div><h3>Shared workspace</h3><p>Choose the one server that stores the workspace queue and files.</p></div><span className={`connection-chip ${server ? 'connected' : ''}`}><span />{server ? 'Connected' : 'Offline'}</span></div>
        <label className="field-label" htmlFor="device-name">This device's name</label>
        <input id="device-name" value={draftSettings.deviceName} onChange={(event) => setDraftSettings({ ...draftSettings, deviceName: event.target.value })} maxLength={80} placeholder="For example: Margaret's laptop" />
        <label className="field-label" htmlFor="server-url">Server address</label>
        <input id="server-url" value={draftSettings.serverUrl} onChange={(event) => setDraftSettings({ ...draftSettings, serverUrl: event.target.value })} placeholder="http://192.168.1.50:8000" />
        <p className="field-hint">Every device should use the same address. Leave it blank only when the dashboard is served by FileTrans itself.</p>
        <label className="field-label" htmlFor="access-key">Workspace key <span>(optional)</span></label>
        <input id="access-key" value={draftSettings.accessKey} onChange={(event) => setDraftSettings({ ...draftSettings, accessKey: event.target.value })} type="password" placeholder="Shared only with your team" />
        <label className="host-check"><input type="checkbox" checked={draftSettings.hostThisDevice} onChange={(event) => setDraftSettings({ ...draftSettings, hostThisDevice: event.target.checked })} /><span><strong>This device is the server host</strong><small>Use this on the machine running the FileTrans backend.</small></span></label>
        <div className="share-link-box">
          <div>
            <span className="field-label">Unique device connection address</span>
            <p className="share-link-value">{shareableInvite || 'Save a valid server first to generate a device link.'}</p>
          </div>
          <button className="secondary-button" type="button" onClick={() => void copyShareLink()} disabled={!shareableInvite}>
            {inviteCopied ? 'Copied' : 'Copy address'}
          </button>
        </div>
        <button className="primary-button save-server" type="button" onClick={() => void saveSettings()} disabled={isSavingServer}>{isSavingServer ? 'Checking server…' : 'Save connection'}</button>
      </div>
      <aside className="server-guide">
        <span className="guide-icon"><Icon name="server" size={22} /></span>
        <h3>How shared mode works</h3>
        <ol><li>Run the backend once on a trusted device.</li><li>Copy the unique address and send it to every teammate.</li><li>Each device joins the same workspace and accepts or rejects transfer requests.</li></ol>
        {server ? <div className="server-facts"><p><span>Host</span><strong>{server.name}</strong></p><p><span>LAN address</span><strong>{server.ip}:{server.port}</strong></p><p><span>Workspace ID</span><strong>{settings.workspaceId || server.workspaceId}</strong></p><p><span>File storage</span><strong className="path-value">{server.storage}</strong></p></div> : null}
      </aside>
    </section>
  )

  const pageTitle: Record<View, { title: string; subtitle: string }> = {
    overview: { title: `Hello, ${settings.deviceName.split(' ')[0] || 'there'}`, subtitle: 'Your team’s shared files and requests, all in one place.' },
    transfers: { title: 'Transfers', subtitle: 'Approve incoming shares and follow files you have sent.' },
    files: { title: 'Shared files', subtitle: 'Accepted files are ready from the shared workspace.' },
    devices: { title: 'Devices', subtitle: 'See who is currently connected to this workspace.' },
    settings: { title: 'Workspace settings', subtitle: 'Connect this device to a trusted FileTrans server.' },
    share: { title: 'Share files', subtitle: 'Send a file or folder to a device in this workspace.' },
  }

  const renderSharePage = () => (
    <section className="content-card share-page">
      <div className="section-heading"><div><h3>Share files</h3><p>Send a file or folder to a device in this workspace.</p></div><button className="secondary-button" type="button" onClick={() => setComposerOpen(false)}>Back</button></div>
      <div className="share-page-grid">
        <div className="share-form-panel">
          <label className="field-label" htmlFor="recipient">Send to</label>
          <select id="recipient" value={selectedDeviceId} onChange={(event) => setSelectedDeviceId(event.target.value)}><option value="">Choose an online device</option>{peers.map((device) => <option value={device.id} key={device.id}>{device.name}{device.role === 'server' ? ' • server' : ''}</option>)}</select>
          <div className="file-picker-group"><button className="secondary-button" type="button" onClick={() => openFilePicker('files')}>Files</button><button className="secondary-button" type="button" onClick={() => openFilePicker('folder')}>Folder</button></div>
          <small className="file-mode-hint">Folder uploads are compressed into a .zip before sending.</small>
          <input ref={fileInputRef} type="file" multiple={uploadMode !== 'folder'} onChange={handleFileChange} className="hidden-file-input" />
          <div className="file-picker" aria-live="polite"><span className="file-picker-icon"><Icon name="upload" size={19} /></span><span><strong>{selectedFile ? selectedFile.name : 'No file selected yet'}</strong><small>{selectedFile ? formatBytes(selectedFile.size) : 'Choose files or a folder to upload'}</small></span></div>
          <label className="field-label" htmlFor="share-note">Message <span>(optional)</span></label>
          <textarea id="share-note" rows={5} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Add a short note for the recipient" />
          {isCompressing ? <div className="upload-status-block"><div className="upload-status-row"><span className="loading-spinner" aria-hidden="true" /><span>Compressing folder... {compressionProgress}%</span></div><div className="upload-progress" aria-label="Compression progress"><span className="upload-progress-fill" style={{ width: `${compressionProgress}%` }} /></div></div> : null}
          {isSending ? <div className="upload-status-block"><div className="upload-status-row"><span className="loading-spinner" aria-hidden="true" /><span>{uploadProgress < 100 ? `Uploading to workspace… ${uploadProgress}%` : 'Finalizing share…'}</span></div><div className="upload-progress" aria-label="Upload progress"><span className="upload-progress-fill" style={{ width: `${uploadProgress}%` }} /></div></div> : null}
          <div className="share-action-row">
            <button className="primary-button modal-submit" type="button" disabled={isSending || isCompressing || !selectedFile || !selectedDevice} onClick={() => void handleSend()}>{isSending ? <><span className="loading-spinner" aria-hidden="true" />{`${uploadProgress}%`}</> : <><span>Send share request</span><Icon name="arrow" size={16} /></>}</button>
            {isSending ? <button className="secondary-button danger-button" type="button" onClick={cancelUpload}>Cancel upload</button> : null}
          </div>
          {!peers.length ? <p className="modal-warning">No other online device is visible. Ask your teammate to open this same workspace first.</p> : null}
        </div>
        <aside className="share-help-panel">
          <h4>Share tips</h4>
          <ul>
            <li>Use Folder to package a whole directory into a .zip archive.</li>
            <li>Files are kept in the workspace until the recipient accepts them.</li>
            <li>Large uploads can continue after a brief reconnection.</li>
          </ul>
        </aside>
      </div>
    </section>
  )

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark"><span /><span /><span /><span /></span><strong>filetrans</strong></div>
        <nav className="sidebar-nav" aria-label="Main navigation">
          {navItems.map((item) => <button key={item.id} type="button" className={view === item.id ? 'nav-item active' : 'nav-item'} onClick={() => setView(item.id)}><Icon name={item.icon} size={18} /><span>{item.label}</span>{item.id === 'transfers' && pendingIncoming.length ? <b>{pendingIncoming.length}</b> : null}</button>)}
        </nav>
        <button className="new-share-button" type="button" onClick={openComposer}><span><Icon name="plus" size={16} /></span> New share</button>
        <div className="sidebar-spacer" />
        <div className="upgrade-card"><span className="upgrade-shine" /><strong>Shared workspace</strong><p>Choose one trusted device to keep files and approvals together.</p><button type="button" onClick={() => setView('settings')}>Set up server <Icon name="arrow" size={14} /></button></div>
        <div className="sidebar-footer"><button type="button" onClick={() => setView('settings')}><Icon name="lock" size={16} /> Workspace privacy</button><div className="connection-state"><span className={server ? 'online-state' : 'offline-state'} />{server ? 'Server connected' : 'Server offline'}</div></div>
      </aside>

      <main className="main-panel">
        <header className="topbar"><div><h1>{pageTitle[view].title}</h1><p>{pageTitle[view].subtitle}</p></div><div className="topbar-actions"><button className="icon-button" type="button" onClick={() => void refreshWorkspace()} aria-label="Refresh workspace"><Icon name="refresh" size={18} /></button><div className="today"><span>{new Intl.DateTimeFormat(undefined, { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date())}</span><Icon name="clock" size={16} /></div></div></header>
        {connectionError ? <div className="connection-alert"><Icon name="server" size={18} /><span>{connectionError}</span><button type="button" onClick={() => setView('settings')}>Fix connection</button></div> : null}
        {message ? <div className="toast-message"><span>{message}</span><button type="button" onClick={() => setMessage('')} aria-label="Dismiss message"><Icon name="close" size={15} /></button></div> : null}
        {view === 'share' ? renderSharePage() : null}
        {view !== 'share' && view === 'overview' ? renderOverview() : null}
        {view !== 'share' && view === 'transfers' ? <section className="content-card"><div className="section-heading"><div><h3>All transfers</h3><p>Sent by you and requests waiting for your response.</p></div><button className="primary-button small" type="button" onClick={openComposer}><Icon name="upload" size={16} /> Share a file</button></div>{renderTransferRows(transfers)}</section> : null}
        {view !== 'share' && view === 'files' ? <section className="content-card"><div className="section-heading"><div><h3>Accepted files</h3><p>These files have been approved and are available from the server.</p></div><span className="date-chip">{sharedFiles.length} files</span></div><div className="files-split"><div className="files-column"><h4>Files you sent</h4>{sentSharedFiles.length ? renderTransferRows(sentSharedFiles) : <div className="empty-state"><Icon name="upload" size={23} /><span>No files have been sent from this device yet.</span></div>}</div><div className="files-column"><h4>Files you received</h4>{receivedSharedFiles.length ? renderTransferRows(receivedSharedFiles) : <div className="empty-state"><Icon name="download" size={23} /><span>No files have been received yet.</span></div>}</div></div></section> : null}
        {view !== 'share' && view === 'devices' ? renderDevices() : null}
        {view !== 'share' && view === 'settings' ? renderSettings() : null}
      </main>

      <aside className="activity-panel">
        <section className="profile-card"><div className="profile-avatar">{settings.deviceName.slice(0, 1).toUpperCase()}<span /></div><h2>{settings.deviceName}</h2><p>{settings.hostThisDevice ? 'Server host' : 'Workspace member'}</p><div className="profile-actions"><button type="button" onClick={() => setView('devices')}><Icon name="devices" size={17} /></button><button type="button" onClick={openComposer}><Icon name="upload" size={17} /></button><button type="button" onClick={() => setView('settings')}><Icon name="more" size={17} /></button></div></section>
        <section className="activity-feed"><div className="activity-heading"><h3>Activity</h3><button type="button" onClick={() => setView('transfers')}>See all</button></div>{transfers.length ? transfers.slice(0, 5).map((transfer) => <article className="activity-item" key={transfer.id}><span className={`activity-avatar ${transfer.status}`}>{transfer.requesterName.slice(0, 1).toUpperCase()}</span><div><div className="activity-title"><strong>{transfer.requesterDeviceId === settings.deviceId ? 'You' : transfer.requesterName}</strong><time>{formatDate(transfer.updatedAt)}</time></div><p>{transfer.requesterDeviceId === settings.deviceId ? 'Shared' : 'Sent'} <b>{transfer.fileName}</b></p>{transfer.status === 'pending' && transfer.targetDeviceId === settings.deviceId ? <button className="feed-approval" type="button" onClick={() => void handleDecision(transfer, 'accept')}><Icon name="check" size={14} /> Accept file</button> : null}</div></article>) : <div className="activity-empty"><Icon name="paperclip" size={21} /><p>Your file activity will appear here.</p></div>}</section>
        <button className="activity-composer" type="button" onClick={openComposer}><Icon name="paperclip" size={17} /><span>Share a file with your team</span><Icon name="arrow" size={16} /></button>
      </aside>

      {composerOpen ? <div className="modal-backdrop" role="presentation" onMouseDown={() => setComposerOpen(false)}><section className="share-modal" role="dialog" aria-modal="true" aria-labelledby="share-title" onMouseDown={(event) => event.stopPropagation()}><button className="modal-close" type="button" onClick={() => setComposerOpen(false)} aria-label="Close"><Icon name="close" size={18} /></button><span className="modal-icon"><Icon name="upload" size={22} /></span><h2 id="share-title">Share files</h2><p>It will stay in the workspace until the recipient accepts or declines.</p><label className="field-label" htmlFor="recipient">Send to</label><select id="recipient" value={selectedDeviceId} onChange={(event) => setSelectedDeviceId(event.target.value)}><option value="">Choose an online device</option>{peers.map((device) => <option value={device.id} key={device.id}>{device.name}{device.role === 'server' ? ' • server' : ''}</option>)}</select><div className="file-picker-group"><button className="secondary-button" type="button" onClick={() => openFilePicker('files')}>Files</button><button className="secondary-button" type="button" onClick={() => openFilePicker('folder')}>Folder</button></div><input ref={fileInputRef} type="file" multiple={uploadMode !== 'folder'} onChange={handleFileChange} className="hidden-file-input" /><div className="file-picker" aria-live="polite"><span className="file-picker-icon"><Icon name="upload" size={19} /></span><span><strong>{selectedFile ? selectedFile.name : 'No file selected yet'}</strong><small>{selectedFile ? formatBytes(selectedFile.size) : 'Choose files or a folder to upload'}</small></span></div><label className="field-label" htmlFor="share-note">Message <span>(optional)</span></label><textarea id="share-note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Add a short note for the recipient" />{isSending ? <div className="upload-status-block"><div className="upload-status-row"><span className="loading-spinner" aria-hidden="true" /><span>{uploadProgress < 100 ? `Uploading to workspace… ${uploadProgress}%` : 'Finalizing share…'}</span></div><div className="upload-progress" aria-label="Upload progress"><span className="upload-progress-fill" style={{ width: `${uploadProgress}%` }} /></div></div> : <button className="primary-button modal-submit" type="button" disabled={isSending || !selectedFile || !selectedDevice} onClick={() => void handleSend()}><span>Send share request</span><Icon name="arrow" size={16} /></button>}{!peers.length ? <p className="modal-warning">No other online device is visible. Ask your teammate to open this same workspace first.</p> : null}</section></div> : null}
    </div>
  )
}

export default App
