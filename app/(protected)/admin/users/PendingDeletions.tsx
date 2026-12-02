'use client'

import { useState } from 'react'
import { Card, CardContent } from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import Modal from '@/components/ui/Modal'
import PasswordInput from '@/components/ui/PasswordInput'
import { useToast } from '@/components/ui/Toast'

export interface PendingDeletion {
  _id: string
  name: string
  email: string
  lastActive: string | null
  dueAt: string
  isDue: boolean
  /** The deletion stopped partway and only needs to be finished. */
  isDeleting: boolean
}

const formatDate = (date: string) =>
  new Date(date).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

function saveFile(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  // Not straight away: some browsers (Safari) are still reading it, and the download fails
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Accounts that were sent a deletion warning. Nothing shows when there are none. */
export default function PendingDeletions({ accounts, onChange }: { accounts: PendingDeletion[]; onChange: () => void }) {
  const [selected, setSelected] = useState<PendingDeletion | null>(null)
  if (accounts.length === 0) return null

  const close = () => {
    setSelected(null)
    // It may have been deleted, stopped partway, or found to be active again
    onChange()
  }

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div>
          <h2 className="font-semibold" style={{ color: 'var(--color-text-primary)' }}>Pending deletions</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-muted)' }}>
            Inactive for a year and sent a warning. Anyone who signs in is taken off this list.
          </p>
        </div>
        <ul className="space-y-3">
          {accounts.map((account) => (
            <li key={account._id} className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                <p className="text-sm font-semibold break-words" style={{ color: 'var(--color-text-primary)' }}>{account.name}</p>
                <p className="break-all">{account.email}</p>
                <p>
                  {account.isDeleting ? 'Deletion not finished' : account.isDue ? 'Ready to delete' : `Can sign in until ${formatDate(account.dueAt)}`}
                  {account.lastActive && ` · last active ${formatDate(account.lastActive)}`}
                </p>
              </div>
              {account.isDue && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setSelected(account)}
                  aria-label={`${account.isDeleting ? 'Finish deleting' : 'Back up and delete'} ${account.email}`}
                >
                  {account.isDeleting ? 'Finish deleting' : 'Back up and delete'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
      <Modal open={selected !== null} onClose={close} title="Back up and delete account">
        {selected && <DeleteAccountSteps key={selected._id} account={selected} onClose={close} />}
      </Modal>
    </Card>
  )
}

/** Step 1 downloads the backup, step 2 deletes. A deletion that stopped partway starts at step 2. */
function DeleteAccountSteps({ account, onClose }: { account: PendingDeletion; onClose: () => void }) {
  const { toast } = useToast()
  const [password, setPassword] = useState('')
  const [backup, setBackup] = useState<{ id: string; deleteFileBy: string } | null>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)

  const request = async (path: string, method: string, body: object, onSuccess: (text: string) => void) => {
    setWorking(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/users/${account._id}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const text = await res.text()
      if (res.ok) onSuccess(text)
      else setError(JSON.parse(text).error ?? 'Something went wrong')
    } catch {
      setError('Something went wrong. Please try again.')
    } finally {
      setWorking(false)
    }
  }

  const downloadBackup = (e: React.FormEvent) => {
    e.preventDefault()
    if (!password || working) return
    return request('/backup', 'POST', { password }, (text) => {
      // Throws if the file was cut off, so there's no id to delete with
      const { backupId, deleteFileBy } = JSON.parse(text) as { backupId: string; deleteFileBy: string }
      saveFile(text, `waiseka-backup-${account._id}.json`)
      setPassword('')
      setBackup({ id: backupId, deleteFileBy })
    })
  }

  const deleteAccount = () => request('', 'DELETE', { backupId: backup?.id }, () => {
    toast(`${account.email} was permanently deleted`, 'success')
    onClose()
  })

  if (!backup && !account.isDeleting) {
    return (
      <form onSubmit={downloadBackup} className="space-y-4">
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
          <strong>Step 1 of 2.</strong> Download a backup of everything in <strong>{account.email}</strong>. It contains
          personal financial data, so keep it somewhere private. This doesn&apos;t delete anything.
        </p>
        <PasswordInput
          label="Your admin password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          autoFocus
          error={error || undefined}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={working} disabled={!password}>Download backup</Button>
        </div>
      </form>
    )
  }

  return (
    <div className="space-y-4">
      <p className="text-sm" style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
        {backup ? (
          <>
            <strong>Step 2 of 2.</strong> Open the downloaded file to check it saved properly. Privacy Policy: delete that
            file by {formatDate(backup.deleteFileBy)}.
          </>
        ) : (
          'This deletion stopped partway. Use the backup you downloaded earlier; a new one would be incomplete.'
        )}
      </p>
      <p className="text-sm" style={{ color: 'var(--color-text-primary)', lineHeight: 1.6 }}>
        This permanently deletes <strong>{account.email}</strong> and all their data. You can&apos;t undo it.
      </p>
      {error && <p role="alert" className="text-sm" style={{ color: 'var(--color-expense)' }}>{error}</p>}
      {/* Cancel is where "Download backup" was, so a double click there can't delete anything */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="danger" loading={working} onClick={deleteAccount}>Delete permanently</Button>
        <Button type="button" variant="ghost" onClick={onClose} disabled={working} autoFocus>Cancel</Button>
      </div>
    </div>
  )
}
