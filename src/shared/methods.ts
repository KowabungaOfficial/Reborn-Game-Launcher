import type { Api } from './types'

export const METHODS = [
  'state', 'detectStores', 'chooseStores', 'finishSetup', 'dismissNewStores', 'rescan', 'pickFolder', 'pickExe', 'scanFolder', 'addFolderGames',
  'forgetFolder', 'romFind', 'romAdd', 'romForget', 'setPlayer', 'addEmulator', 'removeEmulator', 'addGame', 'listExes', 'updateGame', 'setExe', 'setCover', 'removeGame', 'play', 'endSession', 'backup', 'backupAll', 'saves', 'locations',
  'addSavePath', 'removeSavePath', 'restore', 'conflict', 'resolve', 'openPath', 'openLink', 'setSettings', 'cloudConnect', 'cloudAnswer',
  'cloudCancel', 'cloudDisconnect', 'cloudGuessFolder',
  'protonVersions', 'protonDownload', 'protonRemove', 'setSteamTool',
  'parts', 'setPart', 'installParts', 'addInstallers', 'changeInstaller', 'startInstalls', 'skipInstall', 'pickInstalled', 'pickInstalledDir', 'finishInstalls',
  'modAnswer', 'modInstall', 'modRemove', 'modAskAgain', 'updateCheck', 'updateAnswer', 'updateCancel', 'copyText', 'power', 'shade', 'fullscreen', 'batteryReport', 'batteryRefresh', 'padLearn', 'padMap', 'padRumble', 'quit',
  'signIn', 'signOut', 'refreshAccounts', 'installPlan', 'install', 'openElsewhere', 'getHelper', 'refreshGame', 'uninstall', 'download', 'launchers', 'launcherGet', 'launcherOpen', 'rockstarSite', 'shopLook', 'shopTake', 'shopLeft', 'chatOpen', 'chatClose', 'chatOlder', 'chatSend', 'chatAgain', 'chatPage', 'invite', 'join', 'answerInvite', 'stagePlace', 'stagePad', 'stageClose', 'chooserList', 'chooserDone', 'keyboard', 'steamAdd', 'steamRemove', 'fetchClear', 'trophies', 'profile', 'setProfile', 'pickPicture', 'setDeviceName', 'protonDb', 'linuxTools', 'deckyGet', 'deckyZip', 'gridConnect', 'gridForget', 'gridLook', 'gridUse',
] as const satisfies readonly (keyof Api)[]

export type Handlers = Pick<Api, (typeof METHODS)[number]>
