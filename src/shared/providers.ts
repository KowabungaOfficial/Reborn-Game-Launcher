import type { ConnectMethod } from './types'

export interface Field {
  key: string
  label: string
  type?: 'text' | 'password' | 'url' | 'folder'
  placeholder?: string
  help?: string
  optional?: boolean
}

export interface Provider {
  id: string
  name: string
  group: 'open' | 'other' | 'custom'
  /** First entry is the one offered first. */
  methods: ConnectMethod[]
  /** What happens when "Connect" is pressed. */
  signin?: 'browser' | 'form' | 'nextcloud'
  intro?: string
  fields?: Field[]
  /** Rarely needed fields, folded away. */
  advanced?: { label: string; intro: string; link?: { label: string; url: string }; fields: Field[] }
  link?: { label: string; url: string }
  warning?: string
  folderIntro?: string
}

const folderIntro = (app: string) =>
  `Uses the folder that the ${app} app keeps in sync on this PC. The launcher puts saves in it and the ${app} app uploads them.`

const email: Field = { key: 'email', label: 'Email', placeholder: 'you@example.com' }
const password: Field = { key: 'password', label: 'Password', type: 'password' }

/** The dropdown, in order: open source clouds first, then the rest. */
export const PROVIDERS: Provider[] = [
  {
    id: 'nextcloud', name: 'Nextcloud', group: 'open', methods: ['signin', 'folder'], signin: 'nextcloud',
    intro: 'Type your server address, then approve Reborn Game Launcher in your browser. Your password never reaches it.',
    fields: [{ key: 'server', label: 'Server address', type: 'url', placeholder: 'cloud.example.com' }],
    folderIntro: folderIntro('Nextcloud'),
  },
  {
    id: 'proton', name: 'Proton Drive', group: 'open', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Sign in with your Proton account.',
    fields: [
      { key: 'username', label: 'Proton username or email' }, password,
      { key: '2fa', label: 'Two-factor code', optional: true, help: 'Only if your account uses one.' },
    ],
    warning: 'Direct sign-in to Proton Drive is still in beta. If it fails, use the Proton Drive app’s folder instead.',
    folderIntro: folderIntro('Proton Drive'),
  },
  {
    id: 'filen', name: 'Filen', group: 'open', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Filen needs your password and an API key. The Filen command line app prints the key with “export-api-key”.',
    link: { label: 'Get the Filen command line app', url: 'https://github.com/FilenCloudDienste/filen-cli' },
    fields: [email, password, { key: 'api_key', label: 'API key', type: 'password' }],
    folderIntro: folderIntro('Filen'),
  },
  {
    id: 'internxt', name: 'Internxt', group: 'open', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Sign in with your Internxt account.',
    fields: [email, password],
    warning: 'Internxt only allows this on some plans. If it is refused, use the Internxt app’s folder instead.',
    folderIntro: folderIntro('Internxt'),
  },

  {
    id: 'gdrive', name: 'Google Drive', group: 'other', methods: ['signin', 'folder'], signin: 'browser',
    intro: 'Sign in with Google in your browser. The launcher only gets access to the files it creates.',
    advanced: {
      label: 'Use my own Google client ID',
      intro: 'Google is retiring the shared ID that sign-in uses by default. If sign-in is refused, make a free ID of your own, or use the Google Drive app’s folder. Use the same ID on every PC.',
      link: { label: 'How to make a client ID', url: 'https://rclone.org/drive/#making-your-own-client-id' },
      fields: [
        { key: 'client_id', label: 'Client ID', optional: true },
        { key: 'client_secret', label: 'Client secret', type: 'password', optional: true },
      ],
    },
    folderIntro: folderIntro('Google Drive'),
  },
  {
    id: 'onedrive', name: 'Microsoft OneDrive', group: 'other', methods: ['signin', 'folder'], signin: 'browser',
    intro: 'Sign in with Microsoft in your browser.', folderIntro: folderIntro('OneDrive'),
  },
  {
    id: 'dropbox', name: 'Dropbox', group: 'other', methods: ['signin', 'folder'], signin: 'browser',
    intro: 'Sign in with Dropbox in your browser.', folderIntro: folderIntro('Dropbox'),
  },
  {
    id: 'icloud', name: 'Apple iCloud Drive', group: 'other', methods: ['folder', 'signin'], signin: 'form',
    intro: 'Sign in with your Apple Account. Apple sends a code to your devices. App-specific passwords don’t work here.',
    fields: [{ key: 'apple_id', label: 'Apple Account email' }, password],
    warning: 'Direct sign-in is experimental and Apple ends it after 30 days, so you would sign in again each month. The iCloud for Windows folder lasts.',
    folderIntro: folderIntro('iCloud'),
  },
  {
    id: 'mega', name: 'MEGA', group: 'other', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Sign in with your MEGA account.',
    fields: [email, password, { key: '2fa', label: 'Two-factor code', optional: true, help: 'Only if your account uses one.' }],
    folderIntro: folderIntro('MEGA'),
  },
  {
    id: 'icedrive', name: 'Icedrive', group: 'other', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Needs a paid Icedrive plan. Make an access key on the Icedrive site: your avatar, then “2FA & Access”.',
    fields: [email, { key: 'password', label: 'Access key', type: 'password' }],
    folderIntro: folderIntro('Icedrive'),
  },
  {
    id: 'pcloud', name: 'pCloud', group: 'other', methods: ['signin', 'folder'], signin: 'browser',
    intro: 'Sign in with pCloud in your browser.', folderIntro: folderIntro('pCloud'),
  },
  {
    id: 'koofr', name: 'Koofr', group: 'other', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Koofr uses a separate app password. Make one in your Koofr preferences.',
    link: { label: 'Make a Koofr app password', url: 'https://app.koofr.net/app/admin/preferences/password' },
    fields: [email, { key: 'password', label: 'App password', type: 'password' }],
    folderIntro: folderIntro('Koofr'),
  },
  {
    id: 'box', name: 'Box', group: 'other', methods: ['signin', 'folder'], signin: 'browser',
    intro: 'Sign in with Box in your browser.', folderIntro: folderIntro('Box'),
  },
  {
    id: 'idrive', name: 'IDrive', group: 'other', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Connects to IDrive e2 storage. Your region’s endpoint and access keys are in the e2 console. For a normal IDrive backup account, use its Cloud Drive folder instead.',
    fields: [
      { key: 'endpoint', label: 'Region endpoint', type: 'url', placeholder: 'from your e2 console' },
      { key: 'access_key_id', label: 'Access key ID' },
      { key: 'secret_access_key', label: 'Secret access key', type: 'password' },
      { key: 'bucket', label: 'Bucket' },
    ],
    folderIntro: folderIntro('IDrive Cloud Drive'),
  },
  {
    id: 'sync', name: 'Sync.com', group: 'other', methods: ['folder'],
    folderIntro: 'Sync.com doesn’t let other apps sign in. The launcher puts saves in your Sync folder and the Sync app uploads them.',
  },
  {
    id: 'jottacloud', name: 'Jottacloud', group: 'other', methods: ['signin', 'folder'], signin: 'form',
    intro: 'Make a personal login token on the Jottacloud site, under Settings, then Security. Each token works once.',
    link: { label: 'Make a login token', url: 'https://www.jottacloud.com/web/secure' },
    fields: [{ key: 'token', label: 'Personal login token', type: 'password' }],
    folderIntro: folderIntro('Jottacloud'),
  },
  {
    id: 'tresorit', name: 'Tresorit', group: 'other', methods: ['folder'],
    folderIntro: 'Tresorit has no sign-in that the launcher can use. Pick a folder that Tresorit keeps in sync, and the Tresorit app uploads the saves.',
  },

  {
    id: 'webdav', name: 'Custom WebDAV server', group: 'custom', methods: ['signin'], signin: 'form',
    intro: 'Works with ownCloud, Synology, Seafile and most other servers.',
    fields: [
      { key: 'url', label: 'WebDAV address', type: 'url', placeholder: 'https://example.com/dav' },
      { key: 'user', label: 'Username', optional: true },
      { key: 'password', label: 'Password', type: 'password', optional: true },
    ],
  },
  {
    id: 's3', name: 'Custom S3-compatible storage', group: 'custom', methods: ['signin'], signin: 'form',
    intro: 'Works with MinIO, Garage, Backblaze B2, Cloudflare R2, Wasabi, Amazon S3 and others.',
    fields: [
      { key: 'endpoint', label: 'Endpoint', type: 'url', placeholder: 'https://s3.example.com' },
      { key: 'access_key_id', label: 'Access key ID' },
      { key: 'secret_access_key', label: 'Secret access key', type: 'password' },
      { key: 'bucket', label: 'Bucket' },
      { key: 'region', label: 'Region', optional: true, help: 'Leave empty if your storage doesn’t use regions.' },
    ],
  },
  {
    id: 'folder', name: 'Custom synced folder', group: 'custom', methods: ['folder'],
    folderIntro: 'Any folder that something else syncs: Syncthing, a network drive, a USB stick.',
  },
]

export const PROVIDER_GROUPS: { id: Provider['group']; label: string }[] = [
  { id: 'open', label: 'Open source' },
  { id: 'other', label: 'Other clouds' },
  { id: 'custom', label: 'Your own storage' },
]

export const providerById = (id?: string) => PROVIDERS.find((p) => p.id === id)
