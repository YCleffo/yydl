import { formatTime } from "./formatTime.js";

// A percentage describes processed audio. Matching a line is a separate
// result: silence, unknown language and repeated choruses are all possible.
export function analysisProgress(track, target, timing, lyrics, model) {
    if (lyrics?.generated) return {
        caption: lyrics.partial && !target?.scanned && target?.checked < track.duration - .25
            ? "Распознаю дальше" : lyrics.partial ? "Распознаны отдельные фразы" : "Возможны ошибки распознавания",
        detail: lyrics.partial ? "Строк · " + lyrics.lines.length : "",
    };
    const marks = timing?.marks.filter(mark => mark[2] !== "fragment").length || 0;
    const detail = timing?.checkCues && target?.offline?.started == null
        ? "Метки из каталога · " + timing.lineCount
        : marks ? "Метки · " + marks + " из " + timing.lineCount
            : lyrics?.estimated || lyrics?.untimed ? "Без меток времени" : "";
    const seconds = target?.scanned ? track.duration : target?.checked || 0;
    const canChoose = !!(target?.unavailable || (target?.scanned && !lyrics && !target.alignment)) &&
        track.duration > 0 && track.duration <= 600 && /^\d{1,20}$/.test(track.id);
    if (marks && marks === timing.lineCount && !lyrics?.untimed)
        return { caption: "Метки готовы", detail, canChoose: false };
    if (Number.isFinite(model)) return model < 0
        ? { caption: "Языковой пакет недоступен", detail }
        : { caption: "Загружаю языковой пакет", percent: model, detail };
    if (timing?.checkCues && target?.offline?.started == null)
        return { detail, caption: lyrics?.adjusted === "voice" ? "Сдвиг проверен по голосу" : "" };
    if (target?.draft && !target.alignment && target.unavailable && !target.listening)
        return { detail: "Сверка при воспроизведении", canChoose };
    const review = target?.coverage?.review;
    if (review && !target.scanned) return {
        caption: review.isolated ? "Сверяю пропуски" : "Уточняю в фоне", detail, canChoose: false,
        percent: Math.floor(100 * (review.total - review.jobs.length) / review.total),
    };
    if (target?.scanned && lyrics?.estimated) return {
        caption: target.listening ? "Сверяю с вокалом" : "Не все строки распознаны", detail, canChoose: false,
    };
    if (!target || (!target.listening && target.offline?.started == null && !seconds))
        return { detail, canChoose };
    // Live audio only arrives as the track plays. A percentage of the song
    // would look like a blocking job even after lyrics are already following.
    if (!target.scanned && target.offline?.started == null) {
        if (target.draft && !target.alignment) return {
            caption: seconds < track.duration - .25 ? "Слушаю вокал" : "Запись закончилась",
            detail: formatTime(seconds) + " из " + formatTime(track.duration), canChoose,
        };
        return { caption: "Сверяю с вокалом", detail: marks ? detail : "Проверено " + formatTime(seconds), canChoose };
    }
    const percent = track.duration > 0
        ? Math.min(target.scanned ? 100 : 99, Math.floor(100 * seconds / track.duration + 1e-6)) : undefined;
    const elapsed = (Date.now() - target.offline?.started) / 1000;
    const rate = !target.scanned && elapsed >= .5 && seconds ? " · ×" + (seconds / elapsed).toFixed(1) : "";
    const caption = (target.scanned ? "Файл проверен" : target.preparing ? "Тихая сверка" : "Анализ в фоне") + rate;
    const coverage = percent == null ? "" : formatTime(seconds) + " из " + formatTime(track.duration);
    return { percent, caption, detail: detail || coverage, canChoose };
}
