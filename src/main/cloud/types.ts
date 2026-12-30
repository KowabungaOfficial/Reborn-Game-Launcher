export interface RemoteFile { path: string; size: number }

/** The few things the save engine needs from a cloud. Paths use forward slashes, below the launcher's folder. */
export interface Cloud {
  list(dir: string, recursive: boolean): Promise<RemoteFile[]>
  upload(localFile: string, remotePath: string): Promise<void>
  download(remotePath: string, localFile: string): Promise<void>
  remove(remotePath: string): Promise<void>
}
