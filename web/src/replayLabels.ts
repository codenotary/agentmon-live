// Local to the browser so older snapshots can use the player too.
function labels(title: string, play: string, pause: string, highlights: string, full: string, speed: string, denied: string, empty: string, cutoff: string, evidence: string) {
  return { title, play, pause, highlights, full, speed, denied, empty, cutoff, evidence }
}

const en = labels('Replay', 'Play', 'Pause', 'Highlights', 'Real time', 'Speed', 'Denied', 'No tests ran', 'At last update', 'Evidence')
const languages: Record<string, typeof en> = {
  de: labels('Wiedergabe', 'Abspielen', 'Pause', 'Höhepunkte', 'Echtzeit', 'Tempo', 'Abgelehnt', 'Keine Tests ausgeführt', 'Beim letzten Update', 'Belege'),
  es: labels('Repetición', 'Reproducir', 'Pausa', 'Resumen', 'Tiempo real', 'Velocidad', 'Denegado', 'Ninguna prueba ejecutada', 'En la última actualización', 'Detalles'),
  fr: labels('Relecture', 'Lire', 'Pause', 'Temps forts', 'Temps réel', 'Vitesse', 'Refusé', 'Aucun test exécuté', 'À la dernière mise à jour', 'Détails'),
  ja: labels('リプレイ', '再生', '一時停止', 'ハイライト', '実時間', '速度', '拒否', 'テスト未実行', '最終更新時', '詳細'),
  zh: labels('回放', '播放', '暂停', '精彩片段', '实时', '速度', '已拒绝', '未运行测试', '上次更新时', '详情'),
}

function story(partial: string, retry: string, open: string, edits: string, cut: string, changed: string, delegated: string) {
  return { partial, retry, open, edits, cut, changed, delegated }
}
const stories: Record<string, ReturnType<typeof story>> = {
  en: story('Partial snapshot', 'Trying the failed call again', 'Retry still open at last update', 'Edits', 'End of replay', 'An edit completed', 'A subagent starts work'),
  de: story('Unvollständige Momentaufnahme', 'Erneuter Versuch', 'Wiederholung beim letzten Update noch offen', 'Änderungen', 'Ende der Wiedergabe', 'Änderung abgeschlossen', 'Ein Unteragent beginnt'),
  es: story('Captura parcial', 'Se reintenta la llamada fallida', 'Reintento pendiente al actualizar', 'Ediciones', 'Fin de la repetición', 'Edición completada', 'Un subagente empieza a trabajar'),
  fr: story('Aperçu partiel', 'Nouvelle tentative après échec', 'Tentative en cours à la dernière mise à jour', 'Modifications', 'Fin de la relecture', 'Modification terminée', 'Un sous-agent démarre'),
  ja: story('部分的な記録', '失敗した呼び出しを再試行', '最終更新時も再試行中', '編集', '再生終了', '編集完了', 'サブエージェントが開始'),
  zh: story('部分快照', '重试失败的调用', '上次更新时仍在重试', '编辑', '回放结束', '编辑完成', '子代理开始工作'),
}
export const replayLabels = (lang: string) => ({ ...(languages[lang] ?? en), ...(stories[lang] ?? stories.en!) })
