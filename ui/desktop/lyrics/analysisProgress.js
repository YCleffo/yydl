import { formatTime } from "./formatTime.js";

// A percentage describes processed audio. Matching a line is a separate
// result: silence, unknown language and repeated choruses are all possible.
export function analysisProgress(track, target, timing, lyrics) {
    if (target?.buffering) return {};
    if (lyrics?.generated) return { caption: "Возможны ошибки распознавания" };
    const marks = timing?.marks.length || 0;
    const detail = marks ? "Метки · " + marks + " из " + timing.lineCount
        : lyrics?.untimed ? "Без меток времени" : lyrics?.estimated ? "Время примерное" : "";
    const seconds = target?.scanned ? track.duration : target?.checked || 0;
    const canChoose = !!(target?.unavailable || (target?.scanned && !lyrics && !target.alignment)) &&
        track.duration > 0 && track.duration <= 600 && /^\d{1,20}$/.test(track.id);
    if (target?.draft && !target.alignment && target.unavailable)
        return { detail: canChoose ? "Для распознавания нужна запись" : "", canChoose };
    if (marks && marks === timing.lineCount && !lyrics?.untimed)
        return { caption: lyrics?.approximate ? "Время примерное" : "Метки готовы", detail, canChoose: false };
    if (!target || (!target.listening && target.offline?.started == null && !seconds))
        return { detail, canChoose };
    // Live audio only arrives as the track plays. A percentage of the song
    // would look like a blocking job even after lyrics are already following.
    if (!target.scanned && target.offline?.started == null) {
        const caption = lyrics?.approximate ? "Время примерное" : "Сверяю с вокалом";
        return { caption, detail: marks ? detail : "Проверено " + formatTime(seconds), canChoose };
    }
    const percent = track.duration > 0
        ? Math.min(100, Math.floor(100 * seconds / track.duration + 1e-6)) : undefined;
    const caption = target.scanned ? "Файл проверен" : "Анализ в фоне";
    const coverage = percent == null ? "" : formatTime(seconds) + " из " + formatTime(track.duration);
    return { percent, caption, detail: detail || coverage, canChoose };
}
