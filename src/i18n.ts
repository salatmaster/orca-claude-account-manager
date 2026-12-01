// The worker's words, in Orca's interface language (`settings.uiLanguage`); English for any other.
export type Lang = 'en' | 'ru'

export const pickLang = (value: unknown): Lang =>
  typeof value === 'string' && value.toLowerCase().startsWith('ru') ? 'ru' : 'en'

const en = {
  project: 'project',
  accountFallback: (id: string) => `account ${id}`,
  newClaude: 'New Claude',
  newClaudeTip: 'Open one Claude tab on the account to the right',
  signedOutSuffix: ' (signed out)',
  openTip: (name: string, where: string, isDefault: boolean) =>
    `Open Claude on ${name} in ${where}${isDefault ? ' (default here)' : ' (one tab)'}`,
  signedOutTip: (name: string) => `${name} is signed out of Claude: sign in to it in Orca`,
  panelTip: 'Claude accounts panel',
  gone: 'this account is no longer in Orca',
  folderGone: (name: string) => `the folder of account “${name}” is gone`,
  signedOut: (name: string) => `account “${name}” is signed out of Claude; sign in to it in Orca`,
  whyPick: 'one-off tab',
  whyWorkspace: "this workspace's account",
  whyParent: "the parent workspace's account",
  whyProject: "the project's account",
  deny: (why: string, problem: string) => `Claude accounts: ${why} — ${problem}. Pick another in the Claude accounts panel.`,
  noWorkspace: 'No workspace is open',
  notLocal: 'This workspace is not on this computer',
  notOpened: (problem: string) => `Not opened: ${problem}`,
  bypassed: 'Orca started Claude without the plugin: the account may not have applied',
  raced: 'Another Claude tab opened here at the same moment; check which one is on which account',
  noSuchAccount: 'No such account',
  accountSignedOut: (name: string) => `${name} is signed out of Claude`,
  noSuchProject: 'No such project',
  noSuchWorkspace: 'No such workspace',
  notifyTitle: (name: string) => `Claude on ${name}`,
  opened: (name: string, where: string) => `Opened a Claude tab on ${name} in ${where}`
}

const ru: typeof en = {
  project: 'проект',
  accountFallback: (id) => `аккаунт ${id}`,
  newClaude: 'Новый Claude',
  newClaudeTip: 'Открыть одну вкладку Claude на аккаунте справа',
  signedOutSuffix: ' (вышел)',
  openTip: (name, where, isDefault) =>
    `Открыть Claude на аккаунте ${name} в ${where}${isDefault ? ' (здесь по умолчанию)' : ' (одна вкладка)'}`,
  signedOutTip: (name) => `Аккаунт ${name} вышел из Claude: войдите в него в Orca`,
  panelTip: 'Панель аккаунтов Claude',
  gone: 'этого аккаунта больше нет в Orca',
  folderGone: (name) => `папки аккаунта «${name}» больше нет`,
  signedOut: (name) => `аккаунт «${name}» вышел из Claude; войдите в него в Orca`,
  whyPick: 'разовая вкладка',
  whyWorkspace: 'аккаунт этого workspace',
  whyParent: 'аккаунт родительского workspace',
  whyProject: 'аккаунт проекта',
  deny: (why, problem) => `Claude accounts: ${why} — ${problem}. Выберите другой в панели «Аккаунты Claude».`,
  noWorkspace: 'Нет открытого workspace',
  notLocal: 'Этот workspace не на этом компьютере',
  notOpened: (problem) => `Не открыл: ${problem}`,
  bypassed: 'Orca запустила Claude мимо плагина: аккаунт мог не примениться',
  raced: 'В этот момент здесь открылась ещё одна вкладка Claude; проверьте, какая на каком аккаунте',
  noSuchAccount: 'Такого аккаунта нет',
  accountSignedOut: (name) => `Аккаунт ${name} вышел из Claude`,
  noSuchProject: 'Такого проекта нет',
  noSuchWorkspace: 'Такого workspace нет',
  notifyTitle: (name) => `Claude на аккаунте ${name}`,
  opened: (name, where) => `Открыта вкладка Claude на аккаунте ${name} в ${where}`
}

export type Words = typeof en
export const words = (lang: Lang): Words => (lang === 'ru' ? ru : en)
