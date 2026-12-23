import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// Custom APIs for renderer
const api = {
  // ── Workspace & Project ────────────────────────────
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  getTutorialPath: () => ipcRenderer.invoke('api:getTutorialPath'),
  getProjects: (workspacePath) => ipcRenderer.invoke('api:getProjects', workspacePath),
  initProject: (payload) => ipcRenderer.invoke('api:initProject', payload),
  getGlobalConfig: () => ipcRenderer.invoke('api:getGlobalConfig'),
  updateGlobalConfig: (conf) => ipcRenderer.invoke('api:updateGlobalConfig', conf),
  getProjectConfig: (projectPath) => ipcRenderer.invoke('api:getProjectConfig', projectPath),
  updateProjectConfig: (projectPath, key, value, type) =>
    ipcRenderer.invoke('api:updateProjectConfig', { project_path: projectPath, config_key: key, config_value: value, config_type: type }),
  loadProject: (projectPath) => ipcRenderer.invoke('api:loadProject', projectPath),
  migrateProject: (projectPath) => ipcRenderer.invoke('api:migrateProject', projectPath),
  modernizeProjects: (workspacePath) => ipcRenderer.invoke('api:modernizeProjects', workspacePath),
  exportFlnote: (payload) => ipcRenderer.invoke('api:exportFlnote', payload),
  exportVault: (payload) => ipcRenderer.invoke('api:exportVault', payload),
  importFlnote: (payload) => ipcRenderer.invoke('api:importFlnote', payload),
  exportReviewPackage: (payload) => ipcRenderer.invoke('api:exportReviewPackage', payload),
  openReviewPackage: (payload) => ipcRenderer.invoke('api:openReviewPackage', payload),
  startReview: (payload) => ipcRenderer.invoke('api:startReview', payload),
  listReviews: () => ipcRenderer.invoke('api:listReviews'),
  saveReviewPackage: (payload) => ipcRenderer.invoke('api:saveReviewPackage', payload),
  finishReview: (payload) => ipcRenderer.invoke('api:finishReview', payload),
  discardReview: (payload) => ipcRenderer.invoke('api:discardReview', payload),
  importReviews: (payload) => ipcRenderer.invoke('api:importReviews', payload),
  pickReviewFiles: () => ipcRenderer.invoke('api:pickReviewFiles'),
  reviewNotes: (payload) => ipcRenderer.invoke('api:reviewNotes', payload),
  reviewCopies: (payload) => ipcRenderer.invoke('api:reviewCopies', payload),
  revokeReviewCopy: (payload) => ipcRenderer.invoke('api:revokeReviewCopy', payload),
  setReviewNoteStatus: (payload) => ipcRenderer.invoke('api:setReviewNoteStatus', payload),
  deleteReceivedReview: (payload) => ipcRenderer.invoke('api:deleteReceivedReview', payload),
  takeLaunchFile: () => ipcRenderer.invoke('api:takeLaunchFile'),
  onLaunchFile: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('launch-file', listener)
    return () => ipcRenderer.removeListener('launch-file', listener)
  },
  // The window is about to close: finish saving, then call closeReady().
  onBeforeClose: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('app:before-close', listener)
    return () => ipcRenderer.removeListener('app:before-close', listener)
  },
  closeReady: () => ipcRenderer.send('app:close-ready'),
  pentimentoStashRead: () => ipcRenderer.invoke('pentimento:stash-read'),
  pentimentoStashWrite: (json) => ipcRenderer.send('pentimento:stash-write', json),
  syncPreview: (payload) => ipcRenderer.invoke('api:syncPreview', payload),
  syncApply: (payload) => ipcRenderer.invoke('api:syncApply', payload),
  remoteSyncStart: (payload) => ipcRenderer.invoke('api:remoteSyncStart', payload),
  cloneSendStart: (payload) => ipcRenderer.invoke('api:cloneSendStart', payload),
  cloneReceiveStart: (payload) => ipcRenderer.invoke('api:cloneReceiveStart', payload),
  remoteSyncStatus: (payload) => ipcRenderer.invoke('api:remoteSyncStatus', payload),
  remoteSyncPreview: (payload) => ipcRenderer.invoke('api:remoteSyncPreview', payload),
  remoteSyncApply: (payload) => ipcRenderer.invoke('api:remoteSyncApply', payload),
  remoteSyncCancel: (payload) => ipcRenderer.invoke('api:remoteSyncCancel', payload),
  pentimentoSessionStart: (payload) => ipcRenderer.invoke('api:pentimentoSessionStart', payload),
  pentimentoFlush: (payload) => ipcRenderer.invoke('api:pentimentoFlush', payload),
  pentimentoSessionEnd: (payload) => ipcRenderer.invoke('api:pentimentoSessionEnd', payload),
  pentimentoAnchorHead: (payload) => ipcRenderer.invoke('api:pentimentoAnchorHead', payload),
  pentimentoReceipts: (payload) => ipcRenderer.invoke('api:pentimentoReceipts', payload),
  pentimentoHeatmap: (payload) => ipcRenderer.invoke('api:pentimentoHeatmap', payload),
  pentimentoOps: (payload) => ipcRenderer.invoke('api:pentimentoOps', payload),
  pentimentoSummary: (payload) => ipcRenderer.invoke('api:pentimentoSummary', payload),
  pentimentoCompact: (payload) => ipcRenderer.invoke('api:pentimentoCompact', payload),
  pentimentoClear: (payload) => ipcRenderer.invoke('api:pentimentoClear', payload),
  pentimentoStorage: (payload) => ipcRenderer.invoke('api:pentimentoStorage', payload),
  pentimentoExportFlptm: (payload) => ipcRenderer.invoke('api:pentimentoExportFlptm', payload),
  pentimentoOpenFlptm: (payload) => ipcRenderer.invoke('api:pentimentoOpenFlptm', payload),
  captureShowcase: (payload) => ipcRenderer.invoke('pentimento:captureShowcase', payload),
  chapterHistoryList: (payload) => ipcRenderer.invoke('api:chapterHistoryList', payload),
  chapterHistoryPreview: (payload) => ipcRenderer.invoke('api:chapterHistoryPreview', payload),
  chapterHistoryPin: (payload) => ipcRenderer.invoke('api:chapterHistoryPin', payload),
  chapterHistoryRestore: (payload) => ipcRenderer.invoke('api:chapterHistoryRestore', payload),
  chapterHistoryStorage: (payload) => ipcRenderer.invoke('api:chapterHistoryStorage', payload),
  chapterHistoryPrune: (payload) => ipcRenderer.invoke('api:chapterHistoryPrune', payload),
  chapterHistoryClear: (payload) => ipcRenderer.invoke('api:chapterHistoryClear', payload),
  getStats: (projectPath) => ipcRenderer.invoke('api:getStats', projectPath),
  getAchievements: (projectPath) => ipcRenderer.invoke('api:getAchievements', projectPath),
  updateStat: (payload) => ipcRenderer.invoke('api:updateStat', payload),
  usageTick: (payload) => ipcRenderer.invoke('api:usageTick', payload),
  usageReport: (payload) => ipcRenderer.invoke('api:usageReport', payload),
  deleteProject: (projectPath) => ipcRenderer.invoke('api:deleteProject', projectPath),
  loadTranslations: (lang) => ipcRenderer.invoke('api:loadTranslations', lang),
  exportProject: (payload) => ipcRenderer.invoke('api:exportProject', payload),
  exportPreview: (payload) => ipcRenderer.invoke('api:exportPreview', payload),
  exportPrintPreview: (payload) => ipcRenderer.invoke('api:exportPrintPreview', payload),
  showItemInFolder: (filepath) => ipcRenderer.invoke('api:showItemInFolder', filepath),

  // ── Chapters ───────────────────────────────────────
  getChapters: (projectPath) => ipcRenderer.invoke('api:getChapters', projectPath),
  getTodos: (projectPath) => ipcRenderer.invoke('api:getTodos', projectPath),
  bookSearch: (payload) => ipcRenderer.invoke('api:bookSearch', payload),
  bookReplace: (payload) => ipcRenderer.invoke('api:bookReplace', payload),
  bookUndo: (payload) => ipcRenderer.invoke('api:bookUndo', payload),
  bookUndoStatus: (payload) => ipcRenderer.invoke('api:bookUndoStatus', payload),
  createChapter: (payload) => ipcRenderer.invoke('api:createChapter', payload),
  bulkCreateChapters: (payload) => ipcRenderer.invoke('api:bulkCreateChapters', payload),
  loadChapterContent: (projectPath, chapterId) =>
    ipcRenderer.invoke('api:loadChapterContent', {
      project_path: projectPath,
      chapter_id: chapterId
    }),
  saveChapterContent: (payload) => ipcRenderer.invoke('api:saveChapterContent', payload),
  updateChapter: (payload) => ipcRenderer.invoke('api:updateChapter', payload),
  deleteChapter: (payload) => ipcRenderer.invoke('api:deleteChapter', payload),
  insertChapter: (payload) => ipcRenderer.invoke('api:insertChapter', payload),

  // ── Characters ─────────────────────────────────────
  getCharacters: (projectPath) => ipcRenderer.invoke('api:getCharacters', projectPath),
  createCharacter: (payload) => ipcRenderer.invoke('api:createCharacter', payload),
  bulkCreateCharacters: (payload) => ipcRenderer.invoke('api:bulkCreateCharacters', payload),
  updateCharacter: (payload) => ipcRenderer.invoke('api:updateCharacter', payload),
  deleteCharacter: (payload) => ipcRenderer.invoke('api:deleteCharacter', payload),

  // ── Locations ──────────────────────────────────────
  getLocations: (projectPath) => ipcRenderer.invoke('api:getLocations', projectPath),
  createLocation: (payload) => ipcRenderer.invoke('api:createLocation', payload),
  updateLocation: (payload) => ipcRenderer.invoke('api:updateLocation', payload),
  deleteLocation: (payload) => ipcRenderer.invoke('api:deleteLocation', payload),
  getWeatherStates: (payload) => ipcRenderer.invoke('api:getWeatherStates', payload),
  createWeatherState: (payload) => ipcRenderer.invoke('api:createWeatherState', payload),
  updateWeatherState: (payload) => ipcRenderer.invoke('api:updateWeatherState', payload),
  deleteWeatherState: (payload) => ipcRenderer.invoke('api:deleteWeatherState', payload),

  // ── Groups ─────────────────────────────────────────
  getGroups: (projectPath) => ipcRenderer.invoke('api:getGroups', projectPath),
  createGroup: (payload) => ipcRenderer.invoke('api:createGroup', payload),
  updateGroup: (payload) => ipcRenderer.invoke('api:updateGroup', payload),
  deleteGroup: (payload) => ipcRenderer.invoke('api:deleteGroup', payload),
  getGroupMembers: (payload) => ipcRenderer.invoke('api:getGroupMembers', payload),
  addGroupMember: (payload) => ipcRenderer.invoke('api:addGroupMember', payload),
  updateGroupMember: (payload) => ipcRenderer.invoke('api:updateGroupMember', payload),
  removeGroupMember: (payload) => ipcRenderer.invoke('api:removeGroupMember', payload),
  getCharacterMemberships: (payload) => ipcRenderer.invoke('api:getCharacterMemberships', payload),

  // ── Entities (for linkification) ───────────────────
  getEntities: (projectPath) => ipcRenderer.invoke('api:getEntities', projectPath),
  createLoreEntity: (payload) => ipcRenderer.invoke('api:createLoreEntity', payload),
  updateLoreEntity: (payload) => ipcRenderer.invoke('api:updateLoreEntity', payload),
  deleteLoreEntity: (payload) => ipcRenderer.invoke('api:deleteLoreEntity', payload),
  appendEntityDescription: (payload) => ipcRenderer.invoke('api:appendEntityDescription', payload),
  addEntityAlias: (payload) => ipcRenderer.invoke('api:addEntityAlias', payload),
  searchEntities: (payload) => ipcRenderer.invoke('api:searchEntities', payload),
  scanEntityReferences: (payload) => ipcRenderer.invoke('api:scanEntityReferences', payload),
  replaceEntityReferences: (payload) => ipcRenderer.invoke('api:replaceEntityReferences', payload),

  // ── Name Generator ────────────────────────────────
  generateName: (payload) => ipcRenderer.invoke('api:generateName', payload),
  generateLocationName: (payload) => ipcRenderer.invoke('api:generateLocationName', payload),
  getNameGenPresets: (payload) => ipcRenderer.invoke('api:getNameGenPresets', payload),
  getNameGenOrigins: (payload) => ipcRenderer.invoke('api:getNameGenOrigins', payload),

  // ── Entity Manager ────────────────────────────────
  bulkDeleteEntities: (payload) => ipcRenderer.invoke('api:bulkDeleteEntities', payload),
  mergeEntities: (payload) => ipcRenderer.invoke('api:mergeEntities', payload),

  // ── Quick Notes ────────────────────────────────────
  getQuickNotes: (projectPath) => ipcRenderer.invoke('api:getQuickNotes', projectPath),
  createQuickNote: (payload) => ipcRenderer.invoke('api:createQuickNote', payload),
  updateQuickNote: (payload) => ipcRenderer.invoke('api:updateQuickNote', payload),
  deleteQuickNote: (payload) => ipcRenderer.invoke('api:deleteQuickNote', payload),

  // ── Annotations ────────────────────────────────────
  getAnnotations: (projectPath) => ipcRenderer.invoke('api:getAnnotations', projectPath),
  createAnnotation: (payload) => ipcRenderer.invoke('api:createAnnotation', payload),
  updateAnnotation: (payload) => ipcRenderer.invoke('api:updateAnnotation', payload),
  deleteAnnotation: (payload) => ipcRenderer.invoke('api:deleteAnnotation', payload),

  // ── Knowledge States ──────────────────────────────
  createKnowledge: (payload) => ipcRenderer.invoke('api:createKnowledge', payload),
  updateKnowledge: (payload) => ipcRenderer.invoke('api:updateKnowledge', payload),
  deleteKnowledge: (payload) => ipcRenderer.invoke('api:deleteKnowledge', payload),
  getKnowledgeForEntity: (payload) => ipcRenderer.invoke('api:getKnowledgeForEntity', payload),
  getKnowledgeForCharacter: (payload) =>
    ipcRenderer.invoke('api:getKnowledgeForCharacter', payload),

  // ── Relationships ──────────────────────────────────
  createRelationship: (payload) => ipcRenderer.invoke('api:createRelationship', payload),
  updateRelationship: (payload) => ipcRenderer.invoke('api:updateRelationship', payload),
  deleteRelationship: (payload) => ipcRenderer.invoke('api:deleteRelationship', payload),
  getRelationshipsForCharacter: (payload) => ipcRenderer.invoke('api:getRelationshipsForCharacter', payload),

  // ── Secrets ──────────────────────────────────────
  getSecrets: (projectPath) => ipcRenderer.invoke('api:getSecrets', projectPath),
  createSecret: (payload) => ipcRenderer.invoke('api:createSecret', payload),
  updateSecret: (payload) => ipcRenderer.invoke('api:updateSecret', payload),

  // ── Twists ──────────────────────────────────────
  getTwists: (projectPath) => ipcRenderer.invoke('api:getTwists', projectPath),
  getTwistsForPlanner: (projectPath) => ipcRenderer.invoke('api:getTwistsForPlanner', projectPath),
  createTwist: (payload) => ipcRenderer.invoke('api:createTwist', payload),
  updateTwist: (payload) => ipcRenderer.invoke('api:updateTwist', payload),
  getTwistDetail: (payload) => ipcRenderer.invoke('api:getTwistDetail', payload),
  deleteTwist: (payload) => ipcRenderer.invoke('api:deleteTwist', payload),

  // ── Calendar ─────────────────────────────────────────
  getCalendarConfig: (projectPath) => ipcRenderer.invoke('api:getCalendarConfig', projectPath),
  updateCalendarConfig: (payload) => ipcRenderer.invoke('api:updateCalendarConfig', payload),
  renameCalendarMonths: (payload) => ipcRenderer.invoke('api:renameCalendarMonths', payload),
  calculateAge: (payload) => ipcRenderer.invoke('api:calculateAge', payload),

  // ── History Timeline ────────────────────────────────
  getHistoryEntries: (payload) => ipcRenderer.invoke('api:getHistoryEntries', payload),
  listHistoryEntries: (payload) => ipcRenderer.invoke('api:getHistoryEntries', payload),
  createHistoryEntry: (payload) => ipcRenderer.invoke('api:createHistoryEntry', payload),
  updateHistoryEntry: (payload) => ipcRenderer.invoke('api:updateHistoryEntry', payload),
  deleteHistoryEntry: (payload) => ipcRenderer.invoke('api:deleteHistoryEntry', payload),

  // ── World Times ─────────────────────────────────────
  getWorldTimes: (p) => ipcRenderer.invoke('api:getWorldTimes', p),
  createWorldTime: (p) => ipcRenderer.invoke('api:createWorldTime', p),
  updateWorldTime: (p) => ipcRenderer.invoke('api:updateWorldTime', p),
  deleteWorldTime: (p) => ipcRenderer.invoke('api:deleteWorldTime', p),

  // ── Sketchboards ───────────────────────────────────
  listBoards: (p) => ipcRenderer.invoke('api:listBoards', p),
  createBoard: (p) => ipcRenderer.invoke('api:createBoard', p),
  updateBoard: (p) => ipcRenderer.invoke('api:updateBoard', p),
  deleteBoard: (p) => ipcRenderer.invoke('api:deleteBoard', p),
  loadBoard: (p) => ipcRenderer.invoke('api:loadBoard', p),
  boardBatch: (p) => ipcRenderer.invoke('api:boardBatch', p),
  boardsForEntity: (p) => ipcRenderer.invoke('api:boardsForEntity', p),
  generatedBoard: (p) => ipcRenderer.invoke('api:generatedBoard', p),

  // ── Image References ────────────────────────────────
  openImage: () => ipcRenderer.invoke('dialog:openImage'),
  openFont: () => ipcRenderer.invoke('dialog:openFont'),
  uploadImageRef: (payload) => ipcRenderer.invoke('api:uploadImageRef', payload),
  coverGet: (payload) => ipcRenderer.invoke('api:coverGet', payload),
  coverAddImage: (payload) => ipcRenderer.invoke('api:coverAddImage', payload),
  coverAddFont: (payload) => ipcRenderer.invoke('api:coverAddFont', payload),
  coverSave: (payload) => ipcRenderer.invoke('api:coverSave', payload),
  coverCleanup: (payload) => ipcRenderer.invoke('api:coverCleanup', payload),
  coverExportWrap: (payload) => ipcRenderer.invoke('api:coverExportWrap', payload),
  coverReadImage: (payload) => ipcRenderer.invoke('api:coverReadImage', payload),
  readAssetImage: (payload) => ipcRenderer.invoke('api:readAssetImage', payload),
  coverFontPackStatus: () => ipcRenderer.invoke('api:coverFontPackStatus', {}),
  coverFontPackDownload: () => ipcRenderer.invoke('api:coverFontPackDownload', {}),
  coverFontPackRemove: () => ipcRenderer.invoke('api:coverFontPackRemove', {}),
  coverReadFont: (payload) => ipcRenderer.invoke('api:coverReadFont', payload),
  createImageRef: (payload) => ipcRenderer.invoke('api:createImageRef', payload),
  saveIconCrop: (payload) => ipcRenderer.invoke('api:saveIconCrop', payload),
  updateImageRef: (payload) => ipcRenderer.invoke('api:updateImageRef', payload),
  deleteImageRef: (payload) => ipcRenderer.invoke('api:deleteImageRef', payload),
  getImageRefsForEntity: (payload) => ipcRenderer.invoke('api:getImageRefsForEntity', payload),
  getBulkEntityIcons: (payload) => ipcRenderer.invoke('api:getBulkEntityIcons', payload),
  deleteAssetFile: (payload) => ipcRenderer.invoke('api:deleteAssetFile', payload),

  // ── Planner ──────────────────────────────────────────
  loadPlanner: (projectPath) => ipcRenderer.invoke('api:loadPlanner', projectPath),
  updatePlannerSettings: (payload) => ipcRenderer.invoke('api:updatePlannerSettings', payload),
  savePlannerBlock: (payload) => ipcRenderer.invoke('api:savePlannerBlock', payload),
  savePlannerArc: (payload) => ipcRenderer.invoke('api:savePlannerArc', payload),
  deletePlannerBlock: (payload) => ipcRenderer.invoke('api:deletePlannerBlock', payload),
  deletePlannerArc: (payload) => ipcRenderer.invoke('api:deletePlannerArc', payload),
  getPlannerFrameworks: () => ipcRenderer.invoke('api:getPlannerFrameworks'),
  getFrameworkRecommendations: (payload) => ipcRenderer.invoke('api:getFrameworkRecommendations', payload),
  synthesizeArchitecture: (payload) => ipcRenderer.invoke('api:synthesizeArchitecture', payload),
  applyPlannerFramework: (payload) => ipcRenderer.invoke('api:applyPlannerFramework', payload),

  // ── Import ─────────────────────────────────────────
  openFile: (filters) => ipcRenderer.invoke('dialog:openFile', filters),
  saveBoardFile: (payload) => ipcRenderer.invoke('dialog:saveBoardFile', payload),
  openBoardFile: (filters) => ipcRenderer.invoke('dialog:openBoardFile', filters),
  openFiles: (filters) => ipcRenderer.invoke('dialog:openFiles', filters),
  // Dropped files no longer carry .path (Electron 32+); this recovers it.
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || ''
    } catch {
      return ''
    }
  },
  importSplitPreview: (payload) => ipcRenderer.invoke('api:importSplitPreview', payload),
  importConfirmSplits: (payload) => ipcRenderer.invoke('api:importConfirmSplits', payload),
  importNerExtract: (payload) => ipcRenderer.invoke('api:importNerExtract', payload),
  importNerAnalyze: (payload) => ipcRenderer.invoke('api:importNerAnalyze', payload),
  importNerProgress: (jobId) => ipcRenderer.invoke('api:importNerProgress', jobId),
  importBulkCreateEntities: (payload) => ipcRenderer.invoke('api:importBulkCreateEntities', payload),
  importExternalEntities: (payload) => ipcRenderer.invoke('api:importExternalEntities', payload),
  importExternalEntitiesConfirm: (payload) => ipcRenderer.invoke('api:importExternalEntitiesConfirm', payload),

  // ── NLP Configuration ──────────────────────────────
  checkNlpModel: (langCode) => ipcRenderer.invoke('api:checkNlpModel', langCode),
  loadNlpModel: (language) => ipcRenderer.invoke('api:loadNlpModel', language),
  onDownloadProgress: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('language-download-progress', listener)
    return () => ipcRenderer.removeListener('language-download-progress', listener)
  },

  // ── Janitor ────────────────────────────────────────
  janitorAnalyze: (payload) => ipcRenderer.invoke('api:janitorAnalyze', payload),
  janitorLinkAll: (payload) => ipcRenderer.invoke('api:janitorLinkAll', payload),
  janitorSensesOverview: (payload) => ipcRenderer.invoke('api:janitorSensesOverview', payload),
  storyPulse: (payload) => ipcRenderer.invoke('api:storyPulse', payload),
  storyPulseCorrect: (payload) => ipcRenderer.invoke('api:storyPulseCorrect', payload),

  // ── Synonyms ──────────────────────────────────────
  synonymLookup: (payload) => ipcRenderer.invoke('api:synonymLookup', payload),
  checkWordnetData: () => ipcRenderer.invoke('api:checkWordnetData'),
  ensureWordnetData: () => ipcRenderer.invoke('api:ensureWordnetData'),
  spellCheck: (payload) => ipcRenderer.invoke('api:spellCheck', payload),
  spellCheckIgnore: (payload) => ipcRenderer.invoke('api:spellCheckIgnore', payload),

  // ── Auto Updater ───────────────────────────────────
  checkForUpdates: () => ipcRenderer.invoke('api:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('api:downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('api:installUpdate'),
  onUpdateEvent: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('update-event', listener)
    return () => ipcRenderer.removeListener('update-event', listener)
  },

  // ── Platform (app.fleshnote.org) ───────────────────
  platformGetStatus: () => ipcRenderer.invoke('platform:getStatus'),
  platformLogin: () => ipcRenderer.invoke('platform:login'),
  platformCancelLogin: () => ipcRenderer.invoke('platform:cancelLogin'),
  platformLogout: () => ipcRenderer.invoke('platform:logout'),
  platformListWorks: () => ipcRenderer.invoke('platform:listWorks'),
  platformGetWork: (workId) => ipcRenderer.invoke('platform:getWork', workId),
  platformCreateWork: (payload) => ipcRenderer.invoke('platform:createWork', payload),
  platformListProofs: () => ipcRenderer.invoke('platform:listProofs'),
  platformUpdateProof: (payload) => ipcRenderer.invoke('platform:updateProof', payload),
  platformDeleteProof: (proofId) => ipcRenderer.invoke('platform:deleteProof', proofId),
  platformPublishFlptm: (payload) => ipcRenderer.invoke('platform:publishFlptm', payload),
  platformPublishChapters: (payload) => ipcRenderer.invoke('platform:publishChapters', payload),
  platformListReviewProjects: () => ipcRenderer.invoke('platform:listReviewProjects'),
  platformSendReview: (payload) => ipcRenderer.invoke('platform:sendReview', payload),
  platformPullFeedback: (payload) => ipcRenderer.invoke('platform:pullFeedback', payload),
  platformOpenUrl: (url) => ipcRenderer.invoke('platform:openUrl', url),

  // ── Window Controls ────────────────────────────────
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close')
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
