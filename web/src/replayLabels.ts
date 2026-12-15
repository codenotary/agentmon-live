// Local to the browser so older snapshots can use the player too.
function labels(title: string, partial: string, play: string, pause: string, highlights: string, full: string, speed: string, denied: string, empty: string, cutoff: string, evidence: string) {
  return { title, partial, play, pause, highlights, full, speed, denied, empty, cutoff, evidence }
}

const en = labels('Replay', 'Latest turn · partial snapshot', 'Play', 'Pause', 'Highlights', 'Real time', 'Speed', 'Denied', 'No tests ran', 'At last update', 'Evidence')
const languages: Record<string, typeof en> = {
  de: labels('Wiedergabe', 'Letzter Durchgang · unvollständige Momentaufnahme', 'Abspielen', 'Pause', 'Höhepunkte', 'Echtzeit', 'Tempo', 'Abgelehnt', 'Keine Tests ausgeführt', 'Beim letzten Update', 'Belege'),
  es: labels('Repetición', 'Último turno · captura parcial', 'Reproducir', 'Pausa', 'Resumen', 'Tiempo real', 'Velocidad', 'Denegado', 'Ninguna prueba ejecutada', 'En la última actualización', 'Detalles'),
  fr: labels('Relecture', 'Dernier tour · aperçu partiel', 'Lire', 'Pause', 'Temps forts', 'Temps réel', 'Vitesse', 'Refusé', 'Aucun test exécuté', 'À la dernière mise à jour', 'Détails'),
  ja: labels('リプレイ', '最新ターン · 部分的な記録', '再生', '一時停止', 'ハイライト', '実時間', '速度', '拒否', 'テスト未実行', '最終更新時', '詳細'),
  zh: labels('回放', '最新轮次 · 部分快照', '播放', '暂停', '精彩片段', '实时', '速度', '已拒绝', '未运行测试', '上次更新时', '详情'),
}

export const replayLabels = (lang: string) => languages[lang] ?? en
