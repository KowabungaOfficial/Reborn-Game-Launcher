import type { Api } from './types'

export const METHODS = [
  'state', 'detectStores', 'chooseStores', 'finishSetup', 'dismissNewStores', 'rescan', 'pickFolder', 'pickExe', 'scanFolder', 'addFolderGames',
  'forgetFolder', 'romFind', 'romAdd', 'romForget', 'setPlayer', 'addEmulator', 'removeEmulator', 'addGame', 'recompOf', 'listExes', 'updateGame', 'setExe', 'setStart', 'setCover', 'removeGame', 'play', 'endSession', 'backup', 'backupAll', 'copiesUsed', 'saves', 'locations',
  'addSavePath', 'removeSavePath', 'restore', 'conflict', 'resolve', 'openPath', 'openLink', 'setSettings', 'cloudConnect', 'cloudAnswer',
  'cloudCancel', 'cloudDisconnect', 'cloudGuessFolder',
  'protonVersions', 'protonDownload', 'protonRemove', 'setSteamTool',
  'parts', 'setPart', 'installParts', 'addInstallers', 'changeInstaller', 'startInstalls', 'skipInstall', 'pickInstalled', 'pickInstalledDir', 'finishInstalls',
  'modAnswer', 'modInstall', 'modRemove', 'modSteam', 'modAskAgain', 'updateCheck', 'updateAnswer', 'updateCancel', 'newsRead', 'copyText', 'power', 'shade', 'fullscreen', 'batteryReport', 'batteryRefresh', 'useSettings', 'headsets', 'padLearn', 'padMap', 'padRumble', 'quit',
  'signIn', 'signOut', 'refreshAccounts', 'installPlan', 'install', 'storeFolder', 'storeBrowse', 'storeNet', 'storeForget', 'storeName', 'storeLook', 'storePassword', 'storeHere', 'openElsewhere', 'getHelper', 'refreshGame', 'uninstall', 'download', 'launchers', 'launcherGet', 'launcherOpen', 'rockstarSite', 'shopLook', 'shopTake', 'shopLeft', 'chatOpen', 'chatClose', 'chatOlder', 'chatSend', 'chatAgain', 'chatPage', 'invite', 'join', 'answerInvite', 'stagePlace', 'stagePad', 'stageClose', 'chooserList', 'chooserDone', 'keyboard', 'steamAdd', 'steamRemove', 'fetchClear', 'trophies', 'trophyPage', 'medalTick', 'medalLists', 'medalPick', 'medalFile', 'medalTry', 'medalHear', 'galaxySetup', 'galaxyService', 'closeGame', 'overLeave', 'overShow', 'gameBar', 'profile', 'setProfile', 'pickPicture', 'setDeviceName', 'protonDb', 'linuxTools', 'deckyGet', 'deckyZip', 'artConnect', 'artForget', 'artFor', 'artLook', 'artUse',
] as const satisfies readonly (keyof Api)[]

export type Handlers = Pick<Api, (typeof METHODS)[number]>
