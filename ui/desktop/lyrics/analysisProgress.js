import { formatTime } from "./formatTime.js";

// A percentage describes processed audio. Matching a line is a separate
// result: silence, unknown language and repeated choruses are all possible.
export function analysisProgress(track, target, timing, lyrics) {
    const marks = timing?.marks.length || 0;
    const detail = marks && lyrics?.untimed ? "Метки " + marks + "/" + timing.lineCount + " · нет первой"
        : marks ? "Метки · " + marks + " из " + timing.lineCount
        : lyrics?.untimed ? "Без меток времени" : lyrics?.estimated ? "Время примерное" : "";
    const seconds = target?.checked || 0;
    if (!target || (!target.listening && !target.offline?.started && !seconds))
        return { detail };
    const percent = track.duration > 0
        ? Math.min(100, Math.floor(100 * seconds / track.duration + 1e-6)) : undefined;
    const caption = target.offline?.started ? "Анализ файла" : "Проверено аудио";
    const coverage = percent == null ? "" : formatTime(seconds) + " из " + formatTime(track.duration);
    return { percent, caption, detail: detail || coverage };
}
