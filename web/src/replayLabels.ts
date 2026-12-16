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

function story(partial: string, retry: string, open: string, edits: string, cut: string, delegated: string) {
  return { partial, retry, open, edits, cut, delegated }
}
const stories: Record<string, ReturnType<typeof story>> = {
  en: story('Partial snapshot', 'Trying the failed call again', 'Retry still open at last update', 'Edits', 'End of replay', 'A subagent starts work'),
  de: story('Unvollständige Momentaufnahme', 'Erneuter Versuch', 'Wiederholung beim letzten Update noch offen', 'Änderungen', 'Ende der Wiedergabe', 'Ein Unteragent beginnt'),
  es: story('Captura parcial', 'Se reintenta la llamada fallida', 'Reintento pendiente al actualizar', 'Ediciones', 'Fin de la repetición', 'Un subagente empieza a trabajar'),
  fr: story('Aperçu partiel', 'Nouvelle tentative après échec', 'Tentative en cours à la dernière mise à jour', 'Modifications', 'Fin de la relecture', 'Un sous-agent démarre'),
  ja: story('部分的な記録', '失敗した呼び出しを再試行', '最終更新時も再試行中', '編集', '再生終了', 'サブエージェントが開始'),
  zh: story('部分快照', '重试失败的调用', '上次更新时仍在重试', '编辑', '回放结束', '子代理开始工作'),
}

function desk(idle: string, noFile: string, noShell: string, noOutput: string, noTest: string, noGate: string, commits: string, pushed: string, newPr: string) {
  return { idle, noFile, noShell, noOutput, noTest, noGate, commits, pushed, newPr }
}
const desks: Record<string, ReturnType<typeof desk>> = {
  en: desk('Between calls', 'No file opened so far.', 'Files changed from the shell are not recorded.', 'The output of a successful call is not recorded.', 'No test run recorded', 'Done gate: no decision recorded', 'Commits', 'Pushed', 'PR opened'),
  de: desk('Zwischen Aufrufen', 'Noch keine Datei geöffnet.', 'Über die Shell geänderte Dateien werden nicht erfasst.', 'Die Ausgabe erfolgreicher Aufrufe wird nicht erfasst.', 'Kein Testlauf erfasst', 'Abschlussprüfung: keine Entscheidung erfasst', 'Commits', 'Gepusht', 'PR eröffnet'),
  es: desk('Entre llamadas', 'Aún no se ha abierto ningún archivo.', 'Los archivos cambiados desde la shell no se registran.', 'La salida de una llamada correcta no se registra.', 'Ninguna prueba registrada', 'Control final: ninguna decisión registrada', 'Commits', 'Enviados', 'PR abierta'),
  fr: desk('Entre deux appels', 'Aucun fichier ouvert pour l’instant.', 'Les fichiers modifiés depuis le shell ne sont pas enregistrés.', 'La sortie d’un appel réussi n’est pas enregistrée.', 'Aucun test enregistré', 'Contrôle de fin : aucune décision enregistrée', 'Commits', 'Envoyés', 'PR ouverte'),
  ja: desk('呼び出しの合間', 'まだファイルを開いていません。', 'シェルからの変更は記録されません。', '成功した呼び出しの出力は記録されません。', 'テストの記録なし', '完了チェック：判定の記録なし', 'コミット', 'プッシュ済み', 'PR を作成'),
  zh: desk('调用间隙', '尚未打开文件。', '通过 Shell 修改的文件不会被记录。', '成功调用的输出不会被记录。', '没有测试记录', '完成检查：没有结论记录', '提交', '已推送', '已创建 PR'),
}
export const replayLabels = (lang: string) => ({ ...(languages[lang] ?? en), ...(stories[lang] ?? stories.en!), ...(desks[lang] ?? desks.en!) })
